/**
 * YouTube係：スプレッドシートの予約を見て、YouTube ショートに投稿するプログラム
 * 【版】2026-12-09版その2（大きすぎる動画のエラーをわかりやすく）
 *
 * 「SNS自動投稿」のスプシとは別に、YouTube のチャンネルを持っている Google アカウントで作ります。
 * （スプシと YouTube が別のアカウントでも使えるようにするため）
 *
 * ・「投稿予定」シートの C列が「YouTube」「Instagram＋YouTube」「全部」の行を投稿します
 * ・予約日＋予約時刻を過ぎていて、N列（YouTubeの状態）が空の行だけを投稿します
 * ・G列の動画（.mp4 / .mov 1 つ）を、K列のタイトル・L列の説明文で投稿します
 * ・ショート専用です（縦長か正方形で、3分以内の小さめの動画）。
 *   大きい動画（例：横長で約114MB）は Apps Script が読み込めないので、YouTube Studio から予約してください
 * ・M列に「はい」と書いた行は、「本物そっくりの AI 動画」として YouTube に伝えます
 * ・結果は N列（YouTubeの状態）と O列（YouTube投稿日時）に書き込みます
 *
 * 使う前の準備（くわしくは設定手順書を見てください）
 * 1. 下の SPREADSHEET_URL に、スプシの URL を貼る
 * 2. 左の「サービス」の ＋ から「YouTube Data API v3」を追加する
 * 3. 歯車（プロジェクトの設定）で、タイムゾーンを「(GMT+09:00) 日本標準時 - 東京」にする
 * 4. testYouTube を実行して、許可する（チャンネル名が出れば OK）
 * 5. installTrigger を実行する（30分ごとに自動で動きます）
 */

// ===== ここだけ書きかえる =====
const SPREADSHEET_URL = 'ここにスプシのURLを貼る';

// ===== 基本設定（通常は変更不要） =====
const VERSION = '2026-12-09版その2（大きすぎる動画のエラーをわかりやすく）'; // プログラムの版
const SHEET_NAME = '投稿予定';
const SETTINGS_SHEET_NAME = '設定';
const TIME_LIMIT_MS = 4.5 * 60 * 1000; // Apps Script の 6 分制限より前に打ち切る
const DEFAULT_TIME = '19:00'; // 予約時刻が空のときの時刻（「設定」シートで上書き可）
const TRIGGER_MINUTES = 30; // 自動チェックの間隔（分）

// 列の位置（A列 = 1）。SNS自動投稿のプログラムと同じ並び
const COL = {
  DATE: 1,       // A 予約日
  TIME: 2,       // B 予約時刻
  TARGET: 3,     // C 投稿先
  IMAGES: 7,     // G 画像・動画ファイル名
  STATUS: 8,     // H 状態（X・Instagram）
  YT_TITLE: 11,  // K YouTubeタイトル
  YT_DESC: 12,   // L YouTube説明文
  YT_AI: 13,     // M 本物そっくりのAI動画（はい／空）
  YT_STATUS: 14, // N YouTubeの状態
  YT_DONE: 15,   // O YouTube投稿日時
};
const NUM_COLS = 15;
const YOUTUBE_TARGETS = ['YouTube', 'Instagram＋YouTube', '全部'];
const POSTING_MARK = '投稿中…';

// ===== 自動実行（トリガー）の設定 =====
function installTrigger() {
  removeTrigger_();
  ScriptApp.newTrigger('checkAndPostYouTube').timeBased().everyMinutes(TRIGGER_MINUTES).create();
  console.log('自動実行をオンにしました。' + TRIGGER_MINUTES + '分ごとに予約をチェックします。');
}

function removeTrigger() {
  console.log('自動実行をオフにしました（削除した設定：' + removeTrigger_() + '件）。');
}

function removeTrigger_() {
  let count = 0;
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'checkAndPostYouTube') {
      ScriptApp.deleteTrigger(t);
      count++;
    }
  });
  return count;
}

// ===== 接続テスト =====
/** YouTube とスプシに接続できるか確認する（投稿はしません） */
function testYouTube() {
  console.log('YouTube係の版：' + VERSION);
  const ss = openSpreadsheet_();
  checkTimeZone_(ss);
  const res = YouTube.Channels.list('snippet', { mine: true });
  if (!res.items || res.items.length === 0) {
    throw new Error('このアカウントには YouTube のチャンネルがありません。チャンネルを持っているアカウントで作ってください');
  }
  console.log('YouTube に接続できました。チャンネル：' + res.items[0].snippet.title);
  console.log('スプシにも接続できました：' + ss.getName());
  const folderId = getSetting_(ss, '画像フォルダID');
  if (!folderId) throw new Error('スプシの「設定」シートに画像フォルダIDが入っていません');
  console.log('画像フォルダにも接続できました：' + DriveApp.getFolderById(folderId).getName());
}

// ===== メイン処理 =====
function checkAndPostYouTube() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10 * 1000)) {
    console.log('別の実行が動いているため、今回はスキップしました。');
    return;
  }
  try {
    const startedAt = Date.now();
    const ss = openSpreadsheet_();
    checkTimeZone_(ss);
    const sheet = ss.getSheetByName(SHEET_NAME);
    if (!sheet) throw new Error('「' + SHEET_NAME + '」シートが見つかりません。');
    const lastRow = sheet.getLastRow();
    if (lastRow < 2) return;

    const range = sheet.getRange(2, 1, lastRow - 1, NUM_COLS);
    const rows = range.getValues();
    const displays = range.getDisplayValues();
    const defaultTime = getSetting_(ss, '時刻が空のときの時刻') || DEFAULT_TIME;
    const now = new Date();
    let processed = 0;

    for (let i = 0; i < rows.length; i++) {
      if (Date.now() - startedAt > TIME_LIMIT_MS) {
        console.log('時間切れのため、残りは次回に回します。');
        break;
      }
      const row = rows[i];
      if (YOUTUBE_TARGETS.indexOf(String(row[COL.TARGET - 1]).trim()) === -1) continue;
      if (String(row[COL.YT_STATUS - 1]).trim() !== '') continue; // 投稿済み・エラー・投稿中は飛ばす
      if (String(row[COL.STATUS - 1]).indexOf('見本') !== -1) continue; // 見本の行は飛ばす

      const scheduled = scheduledDate_(row[COL.DATE - 1], displays[i][COL.TIME - 1], defaultTime);
      if (typeof scheduled === 'string') {
        writeCell_(sheet, displays[i], COL.YT_STATUS, 'エラー：' + scheduled);
        continue;
      }
      if (scheduled.getTime() > now.getTime()) continue; // まだ予約時刻になっていない

      processRow_(ss, sheet, row, displays[i]);
      processed++;
    }
    console.log('処理した行数：' + processed);
  } finally {
    lock.releaseLock();
  }
}

/** 1 行分を YouTube に投稿し、結果をシートに書き込む */
function processRow_(ss, sheet, row, display) {
  // 先に「投稿中…」と書いておく（途中で止まっても、二重に投稿しないため）
  writeCell_(sheet, display, COL.YT_STATUS, POSTING_MARK);
  try {
    const title = String(row[COL.YT_TITLE - 1]).trim();
    const description = String(row[COL.YT_DESC - 1]).trim();
    checkText_(title, description);
    const file = findVideo_(ss, String(row[COL.IMAGES - 1]));
    const isAi = String(row[COL.YT_AI - 1]).trim() === 'はい';

    const privacy = privacyStatus_(getSetting_(ss, 'YouTubeの公開設定'));
    const resource = {
      snippet: { title: title, description: description, categoryId: '22' },
      status: {
        privacyStatus: privacy,
        selfDeclaredMadeForKids: getSetting_(ss, 'YouTube 子ども向け') === 'はい',
        containsSyntheticMedia: isAi,
      },
    };
    const video = YouTube.Videos.insert(resource, 'snippet,status', videoBlob_(file));
    if (!video || !video.id) throw new Error('YouTube から動画IDが返ってきませんでした');

    const url = 'https://www.youtube.com/shorts/' + video.id;
    writeLink_(sheet, display, COL.YT_DONE, url);
    const actual = video.status && video.status.privacyStatus;
    if (actual && actual !== privacy) {
      writeCell_(sheet, display, COL.YT_STATUS, '投稿済み（注意：YouTube 側で「' + privacyLabel_(actual) + '」になりました。YouTube Studio で確認してください）');
    } else {
      writeCell_(sheet, display, COL.YT_STATUS, '投稿済み');
    }
  } catch (e) {
    writeCell_(sheet, display, COL.YT_STATUS, 'エラー：' + e.message + '（直したら、このセルを空にすると次回もう一度投稿します）');
  }
}

// ===== チェック =====

function checkText_(title, description) {
  if (title === '') throw new Error('K列の YouTube タイトルが空です');
  if (title.length > 100) throw new Error('YouTube タイトルが100文字を超えています（今は' + title.length + '文字）');
  if (/[<>]/.test(title) || /[<>]/.test(description)) {
    throw new Error('YouTube のタイトルと説明文には「<」「>」を使えません');
  }
  if (Utilities.newBlob(description).getBytes().length > 5000) {
    throw new Error('YouTube 説明文が長すぎます（日本語ならだいたい1600文字まで）');
  }
}

/**
 * 動画の中身を読み込む。
 * 大きすぎて Apps Script が読み込めないときは、わかりやすい言葉に直して知らせる
 */
function videoBlob_(file) {
  try {
    return file.getBlob();
  } catch (e) {
    if (/上限|limit|large|exceed|maximum/i.test(String(e.message))) {
      const mb = Math.round(file.getSize() / 1024 / 1024 * 10) / 10;
      throw new Error('動画「' + file.getName() + '」（約' + mb + 'MB）が大きすぎて、YouTube係では読み込めません。' +
        'YouTube係はショート専用です（縦長か正方形で3分以内の、小さめの動画）。' +
        '大きい動画は YouTube Studio から予約投稿してください。ショートにしたい場合は、画質を下げて書き出し直すと小さくなります');
    }
    throw e;
  }
}

/** G列のファイル名から動画を 1 つ探す */
function findVideo_(ss, cellValue) {
  const names = cellValue.split(/[,、，\n]/)
    .map(function (s) { return s.trim(); })
    .filter(function (s) { return s !== ''; });
  if (names.length === 0) throw new Error('G列に動画のファイル名がありません');
  if (names.length > 1) throw new Error('YouTube に出す行は、G列に動画を 1 つだけ入れてください');
  const folderId = getSetting_(ss, '画像フォルダID');
  if (!folderId) throw new Error('「設定」シートに画像フォルダIDが入っていません');
  const it = DriveApp.getFolderById(folderId).getFilesByName(names[0]);
  if (!it.hasNext()) throw new Error('画像フォルダに「' + names[0] + '」が見つかりません（フォルダがこのアカウントに共有されているかも確認してください）');
  const file = it.next();
  if (it.hasNext()) throw new Error('画像フォルダに「' + names[0] + '」という名前のファイルが複数あります');
  if (!/^video\//.test(file.getMimeType())) throw new Error('「' + names[0] + '」は動画ではありません');
  return file;
}

function privacyStatus_(label) {
  if (label === '限定公開') return 'unlisted';
  if (label === '非公開') return 'private';
  return 'public'; // 空、または「公開」
}

function privacyLabel_(status) {
  return { public: '公開', unlisted: '限定公開', private: '非公開' }[status] || status;
}

// ===== スプシの読み書き =====

function openSpreadsheet_() {
  if (!/^https:\/\/docs\.google\.com\/spreadsheets\//.test(SPREADSHEET_URL)) {
    throw new Error('いちばん上の SPREADSHEET_URL に、スプシの URL を貼ってください');
  }
  return SpreadsheetApp.openByUrl(SPREADSHEET_URL);
}

/** このプログラムとスプシのタイムゾーンがちがうと、予約時刻がずれるので止める */
function checkTimeZone_(ss) {
  const mine = Session.getScriptTimeZone();
  const theirs = ss.getSpreadsheetTimeZone();
  if (mine !== theirs) {
    throw new Error('タイムゾーンがちがいます（このプログラム：' + mine + '、スプシ：' + theirs +
      '）。歯車（プロジェクトの設定）で、スプシと同じタイムゾーンにしてください');
  }
}

/**
 * 書き込む行を、読み込んだときの中身で探し直す。
 * （投稿中に「投稿済みの行を移す」ボタンが押されて、行の位置が変わっても大丈夫なように）
 * H〜J列は SNS自動投稿のプログラムが同時に書きかえることがあるので、比べない。
 */
function rowKey_(values) {
  return values.slice(0, COL.IMAGES).concat(values.slice(COL.YT_TITLE - 1, COL.YT_DESC)).join('\u0001');
}

function findRow_(sheet, display) {
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return -1;
  const key = rowKey_(display);
  const now = sheet.getRange(2, 1, lastRow - 1, COL.YT_DESC).getDisplayValues();
  for (let i = 0; i < now.length; i++) {
    if (rowKey_(now[i]) === key) return i + 2;
  }
  return -1;
}

function writeCell_(sheet, display, col, value) {
  const r = findRow_(sheet, display);
  if (r === -1) {
    console.log('書き込む行が見つかりませんでした（行の中身が変わった可能性）：' + value);
    return;
  }
  sheet.getRange(r, col).setValue(value);
  SpreadsheetApp.flush();
}

/** 投稿日時と URL を書き込む（URL の部分はクリックできるリンクにする） */
function writeLink_(sheet, display, col, url) {
  const r = findRow_(sheet, display);
  if (r === -1) {
    console.log('書き込む行が見つかりませんでした：' + url);
    return;
  }
  const text = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy/MM/dd HH:mm') + ' ' + url;
  const value = SpreadsheetApp.newRichTextValue().setText(text)
    .setLinkUrl(text.length - url.length, text.length, url).build();
  sheet.getRange(r, col).setRichTextValue(value);
  SpreadsheetApp.flush();
}

/** 「設定」シートの A列の項目名に対応する B列の値を返す */
function getSetting_(ss, label) {
  const sheet = ss.getSheetByName(SETTINGS_SHEET_NAME);
  if (!sheet) return '';
  const values = sheet.getRange(1, 1, Math.max(sheet.getLastRow(), 1), 2).getDisplayValues();
  for (let i = 0; i < values.length; i++) {
    if (String(values[i][0]).trim() === label) return String(values[i][1]).trim();
  }
  return '';
}

/** A列の予約日と B列の予約時刻から、予約日時を作る（SNS自動投稿のプログラムと同じ） */
function scheduledDate_(dateValue, timeText, defaultTime) {
  if (!(dateValue instanceof Date) || isNaN(dateValue.getTime())) {
    return 'A列の予約日が日付として読み取れません（例：2026/12/10）';
  }
  let t = String(timeText).trim();
  if (t === '') t = String(defaultTime).trim();
  const m = t.match(/^(\d{1,2})[:：](\d{2})/);
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) {
    return 'B列の予約時刻が読み取れません（例：19:00）';
  }
  return new Date(dateValue.getFullYear(), dateValue.getMonth(), dateValue.getDate(),
    Number(m[1]), Number(m[2]), 0);
}
