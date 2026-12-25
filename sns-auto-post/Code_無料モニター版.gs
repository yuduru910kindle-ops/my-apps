/**
 * スプレッドシートから X と Instagram へ予約投稿するスクリプト
 * 【版】無料モニター版（14日間）2026-12-25
 *
 * 使い方の説明は、このスプシの「使い方」シートを見てください。
 *
 * 【無料期間について】
 * ・はじめて投稿のチェック（checkAndPost）が動いた日を 1 日目として、14 日目の終わりまで投稿できます
 *   （例：1月3日に使い始めたら 1月16日の終わりまで）
 * ・使い始めた日は、シートではなく「スクリプト プロパティ」に記録します
 * ・期間が過ぎると投稿を止め、「状態」の列と「投稿予定」シートの K1 にお知らせを出します
 *
 * ・「投稿予定」シートの 1 行 = 1 つの投稿予約
 * ・予約日＋予約時刻を過ぎていて、「状態」が空の行だけを投稿します（時刻が空なら 19:00）
 * ・結果は「状態」「X投稿日時」「Instagram投稿日時」の列に書き込みます
 * ・投稿済みの行は、メニューの「投稿済みの行を「投稿済み」シートに移す」で片付けられます
 * ・メニューの「予約日の順に並べかえる」で、行を予約日の古い順に並べかえられます
 * ・APIキーなどの秘密の情報は、シートではなく「スクリプト プロパティ」に保存します
 */

// ===== 基本設定（通常は変更不要） =====
const SHEET_NAME = '投稿予定';
const SETTINGS_SHEET_NAME = '設定';
const ARCHIVE_SHEET_NAME = '投稿済み'; // 投稿済みの行の移動先
const GRAPH_API_VERSION = 'v27.0'; // Instagram（Meta）API のバージョン
const MAX_IMAGES = 4;
const X_MAX_IMAGE_BYTES = 5 * 1024 * 1024; // X の画像は 5MB まで
const IG_MAX_IMAGE_BYTES = 8 * 1024 * 1024; // Instagram の画像は 8MB まで
const TIME_LIMIT_MS = 4.5 * 60 * 1000; // Apps Script の 6 分制限より前に打ち切る
const DEFAULT_TIME = '19:00'; // 予約時刻が空のときの時刻（「設定」シートで上書き可）
const TRIGGER_MINUTES = 30; // 自動チェックの間隔（分）。1, 5, 10, 15, 30 のどれか
const VERSION = '無料モニター版（14日間）2026-12-25'; // プログラムの版

// ===== 無料期間 =====
const TRIAL_DAYS = 14; // 使い始めた日を 1 日目として、何日目の終わりまで使えるか
const TRIAL_END_MESSAGE = '無料期間が終わりました。動画版のご案内は公式LINEでお知らせします';
const TRIAL_NOTICE_CELL = 'K1'; // 「投稿予定」シートで、残り日数を表示するセル
const TRIAL_START_KEY = 'TRIAL_START_'; // スクリプト プロパティの名前（後ろにスプシのIDが付く）

// 列の位置（A列 = 1）
const COL = {
  DATE: 1,     // A 予約日
  TIME: 2,     // B 予約時刻
  TARGET: 3,   // C 投稿先
  X_TEXT: 4,   // D X用本文
  IG_TEXT: 5,  // E Instagram用本文
  LINK: 6,     // F リンクURL（Xのみ）
  IMAGES: 7,   // G 画像ファイル名
  STATUS: 8,   // H 状態
  X_DONE: 9,   // I X投稿日時
  IG_DONE: 10, // J Instagram投稿日時
};
const NUM_COLS = 10;

// ===== メニュー =====
function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('SNS自動投稿')
    .addItem('今すぐ予約をチェックして投稿', 'checkAndPost')
    .addItem('投稿済みの行を「' + ARCHIVE_SHEET_NAME + '」シートに移す', 'archivePostedRows')
    .addItem('予約日の順に並べかえる', 'sortByDate')
    .addSeparator()
    .addItem('自動実行（' + TRIGGER_MINUTES + '分ごと）をオンにする', 'installTrigger')
    .addItem('自動実行をオフにする', 'removeTrigger')
    .addSeparator()
    .addItem('X の接続テスト', 'testX')
    .addItem('Instagram の接続テスト', 'testInstagram')
    .addSeparator()
    .addItem('無料期間の残りを確認', 'showTrialStatus')
    .addItem('このプログラムの版を確認', 'showVersion')
    .addToUi();
  try {
    updateTrialNotice_(getTrialInfo_());
  } catch (e) {
    console.log('無料期間の表示を更新できませんでした：' + e.message);
  }
}

function showVersion() {
  notify_('このプログラムの版：' + VERSION);
}

// ===== 予約日の順に並べかえる =====
/**
 * 「投稿予定」シートの行を、予約日＋予約時刻の古い順（上が古い）に並べかえる。
 * メニューから押したときだけ動く（自動では動かない）。
 * ・「見本」の行はいちばん上、予約日が空や読み取れない行はその下、まったく空の行はいちばん下
 * ・予約日時が同じ行は、今の順番のまま
 * ・投稿日時のリンクやプルダウン、右のほうに自分で足した列も、行といっしょに動く
 * ・自動投稿が動いているあいだは並べかえない（書き込む行がずれないように）
 */
function sortByDate() {
  const ui = SpreadsheetApp.getUi();
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName(SHEET_NAME);
  if (!sheet) {
    ui.alert('「' + SHEET_NAME + '」シートが見つかりません。');
    return;
  }

  // 自動投稿と同時に動かないようにする
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(30 * 1000)) {
    ui.alert('いま自動投稿が動いています。少し待ってから、もう一度押してください。');
    return;
  }
  let message = '';
  let keyColumn = 0;       // 作業用の列（並べかえが終わったら空に戻す）
  let addedColumn = false; // 作業用の列を新しく足したかどうか（足したら最後に消す）
  try {
    message = sortRowsByDate_(sheet, function (column, added) {
      keyColumn = column;
      addedColumn = added;
    });
  } finally {
    // 作業用の列を片付ける（とちゅうでエラーになっても、必ず片付ける）
    if (keyColumn > 0) {
      if (addedColumn) {
        sheet.deleteColumn(keyColumn);
      } else {
        sheet.getRange(1, keyColumn, sheet.getMaxRows(), 1).clearContent();
      }
    }
    SpreadsheetApp.flush();
    lock.releaseLock();
  }
  ui.alert(message);
}

/** 並べかえの中身。終わったら、画面に出すメッセージを返す */
function sortRowsByDate_(sheet, useKeyColumn) {
  const lastRow = sheet.getLastRow();
  if (lastRow < 3) return '並べかえる行がありません。';
  const count = lastRow - 1;
  const range = sheet.getRange(2, 1, count, NUM_COLS);
  const values = range.getValues();
  const displays = range.getDisplayValues(); // 時刻は表示どおりの文字（例：19:00）で読む
  const defaultTime = getSetting_('時刻が空のときの時刻') || DEFAULT_TIME;

  // 1 行ずつ「グループ」と「予約日時」を調べる
  // グループ：0＝見本、1＝予約日時が読める行、2＝予約日が空・読めない行、3＝まったく空の行
  const items = values.map(function (row, i) {
    const status = String(displays[i][COL.STATUS - 1]).trim();
    if (status.indexOf('見本') === 0) return { index: i, group: 0, time: 0 };
    const isEmptyRow = displays[i].every(function (v) { return String(v).trim() === ''; });
    if (isEmptyRow) return { index: i, group: 3, time: 0 };
    const when = scheduledDate_(row[COL.DATE - 1], displays[i][COL.TIME - 1], defaultTime);
    if (when instanceof Date) return { index: i, group: 1, time: when.getTime() };
    return { index: i, group: 2, time: 0 };
  });
  items.sort(function (a, b) {
    return (a.group - b.group) || (a.time - b.time) || (a.index - b.index);
  });

  const alreadySorted = items.every(function (item, position) { return item.index === position; });
  if (alreadySorted) return 'もう予約日の順に並んでいます。';

  // 並べたい順番の番号を、いちばん右の列のさらに右（作業用の列）に一時的に書いて、
  // その番号でシートの並べかえ機能を使う（リンクやプルダウンも行といっしょに動く）
  const keyColumn = Math.max(sheet.getLastColumn(), NUM_COLS) + 1;
  let added = false;
  if (sheet.getMaxColumns() < keyColumn) {
    sheet.insertColumnAfter(sheet.getMaxColumns());
    added = true;
  }
  useKeyColumn(keyColumn, added);

  const order = new Array(count);
  items.forEach(function (item, position) { order[item.index] = [position + 1]; });
  sheet.getRange(2, keyColumn, count, 1).setValues(order);
  sheet.getRange(2, 1, count, keyColumn).sort({ column: keyColumn, ascending: true });
  return '予約日の順（上が古い日）に並べかえました。';
}

// ===== 自動実行（トリガー）の設定 =====
function installTrigger() {
  if (getTrialInfo_().expired) {
    notify_(TRIAL_END_MESSAGE);
    return;
  }
  removeTrigger_();
  ScriptApp.newTrigger('checkAndPost').timeBased().everyMinutes(TRIGGER_MINUTES).create();
  notify_('自動実行をオンにしました。' + TRIGGER_MINUTES + '分ごとに予約をチェックします。');
}

function removeTrigger() {
  const count = removeTrigger_();
  notify_('自動実行をオフにしました（削除した設定：' + count + '件）。');
}

function removeTrigger_() {
  let count = 0;
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'checkAndPost') {
      ScriptApp.deleteTrigger(t);
      count++;
    }
  });
  return count;
}

// ===== メイン処理 =====
function checkAndPost() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10 * 1000)) {
    console.log('別の実行が動いているため、今回はスキップしました。');
    return;
  }
  try {
    const startedAt = Date.now();
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const sheet = ss.getSheetByName(SHEET_NAME);
    if (!sheet) throw new Error('「' + SHEET_NAME + '」シートが見つかりません。');

    // 無料期間：はじめて動いたときに使い始めた日を記録し、期限を過ぎていないか確かめる
    const trial = startTrialIfNeeded_();
    updateTrialNotice_(trial);
    if (trial.expired) {
      removeTrigger_(); // 期限が過ぎたら、30分ごとの自動実行も止める
      console.log(TRIAL_END_MESSAGE);
    }

    const lastRow = sheet.getLastRow();
    if (lastRow < 2) return;

    const range = sheet.getRange(2, 1, lastRow - 1, NUM_COLS);
    const rows = range.getValues();
    const displays = range.getDisplayValues(); // 時刻は表示どおりの文字（例：19:00）で読む
    const defaultTime = getSetting_('時刻が空のときの時刻') || DEFAULT_TIME;
    const now = new Date();
    let processed = 0;

    for (let i = 0; i < rows.length; i++) {
      if (Date.now() - startedAt > TIME_LIMIT_MS) {
        console.log('時間切れのため、残りは次回に回します。');
        break;
      }
      const rowNumber = i + 2;
      const row = rows[i];
      const status = String(row[COL.STATUS - 1]).trim();

      // 状態が空の行だけ処理する（「投稿済み」「エラー」「見本」などは飛ばす）
      if (status !== '') continue;

      const isEmptyRow = row.slice(0, COL.IMAGES).every(function (v) {
        return String(v).trim() === '';
      });
      if (isEmptyRow) continue;

      const scheduled = scheduledDate_(row[COL.DATE - 1], displays[i][COL.TIME - 1], defaultTime);
      if (typeof scheduled === 'string') {
        writeStatus_(sheet, rowNumber, 'エラー：' + scheduled);
        continue;
      }
      if (scheduled.getTime() > now.getTime()) continue; // まだ予約時刻になっていない

      if (trial.expired) {
        writeStatus_(sheet, rowNumber, TRIAL_END_MESSAGE); // 期限が過ぎているので投稿しない
        continue;
      }

      processRow_(sheet, rowNumber, row);
      processed++;
    }
    console.log('処理した行数：' + processed);
  } finally {
    lock.releaseLock();
  }
}

/**
 * A列の予約日と B列の予約時刻（「19:00」のような文字）から、予約日時を作る。
 * 読み取れないときはエラーの説明（文字列）を返す。
 */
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

/** 1 行分の投稿を行い、結果をシートに書き込む */
function processRow_(sheet, rowNumber, row) {
  const target = String(row[COL.TARGET - 1]).trim();
  const wantX = target === 'X' || target === '両方';
  const wantIg = target === 'Instagram' || target === '両方';
  if (!wantX && !wantIg) {
    writeStatus_(sheet, rowNumber, 'エラー：C列の投稿先は「X」「Instagram」「両方」のどれかにしてください');
    return;
  }

  const errors = [];
  let xDone = String(row[COL.X_DONE - 1]).trim() !== '';
  let igDone = String(row[COL.IG_DONE - 1]).trim() !== '';

  // 画像ファイルを探す（両方で使うので最初に 1 回だけ）
  let images = [];
  try {
    images = findImages_(String(row[COL.IMAGES - 1]));
  } catch (e) {
    writeStatus_(sheet, rowNumber, 'エラー：' + e.message);
    return;
  }

  if (wantX && !xDone) {
    try {
      const url = postToX_(String(row[COL.X_TEXT - 1]), String(row[COL.LINK - 1]).trim(), images);
      writeDone_(sheet, rowNumber, COL.X_DONE, url);
      xDone = true;
    } catch (e) {
      errors.push('X：' + e.message);
    }
    SpreadsheetApp.flush();
  }

  if (wantIg && !igDone) {
    try {
      const url = postToInstagram_(String(row[COL.IG_TEXT - 1]), images);
      writeDone_(sheet, rowNumber, COL.IG_DONE, url);
      igDone = true;
    } catch (e) {
      errors.push('Instagram：' + e.message);
    }
    SpreadsheetApp.flush();
  }

  if (errors.length > 0) {
    writeStatus_(sheet, rowNumber, 'エラー：' + errors.join(' ／ ') + '（直したら、この「状態」セルを空にすると次回もう一度投稿します。投稿日時が入っているSNSには再投稿しません）');
  } else {
    writeStatus_(sheet, rowNumber, '投稿済み');
  }
}

function writeStatus_(sheet, rowNumber, message) {
  sheet.getRange(rowNumber, COL.STATUS).setValue(message);
  SpreadsheetApp.flush();
}

/** 投稿日時と投稿の URL を書き込む（URL の部分はクリックできるリンクにする） */
function writeDone_(sheet, rowNumber, col, url) {
  const text = formatNow_() + ' ' + url;
  const builder = SpreadsheetApp.newRichTextValue().setText(text);
  if (/^https?:\/\//.test(url)) {
    builder.setLinkUrl(text.length - url.length, text.length, url);
  }
  sheet.getRange(rowNumber, col).setRichTextValue(builder.build());
}

function formatNow_() {
  return Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy/MM/dd HH:mm');
}

// ===== 投稿済みの行を別シートに移す =====

/**
 * 「状態」が「投稿済み」の行を「投稿済み」シートの下に移し、「投稿予定」シートから消す。
 * 「見本」「エラー」の行と、まだ投稿されていない行（状態が空）は動かさない。
 * 消す分だけ下に空の行を足し、プルダウンなどの設定も付け直すので、行数は減らない。
 */
function archivePostedRows() {
  const ui = SpreadsheetApp.getUi();
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName(SHEET_NAME);
  if (!sheet) {
    ui.alert('「' + SHEET_NAME + '」シートが見つかりません。');
    return;
  }
  const lastRow = sheet.getLastRow();
  const statuses = lastRow < 2 ? [] : sheet.getRange(2, COL.STATUS, lastRow - 1, 1).getDisplayValues();
  const rowsToMove = [];
  statuses.forEach(function (r, i) {
    if (String(r[0]).trim() === '投稿済み') rowsToMove.push(i + 2);
  });
  if (rowsToMove.length === 0) {
    ui.alert('「投稿済み」の行はありませんでした。');
    return;
  }

  const answer = ui.alert(
    '投稿済みの行を移します',
    '「投稿済み」の行が ' + rowsToMove.length + ' 行あります。\n' +
    '「' + ARCHIVE_SHEET_NAME + '」シートに移して、「' + SHEET_NAME + '」シートからは消します。\n' +
    '（まだ投稿していない行・見本・エラーの行は、そのまま残ります）\n\nよろしいですか？',
    ui.ButtonSet.OK_CANCEL
  );
  if (answer !== ui.Button.OK) return;

  // 自動投稿と同時に動かないようにする
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(30 * 1000)) {
    ui.alert('いま自動投稿が動いています。少し待ってから、もう一度押してください。');
    return;
  }
  try {
    const archive = getOrCreateArchiveSheet_(ss, sheet);

    // 続いている行をまとめて、上から順に「投稿済み」シートの下へコピーする
    const runs = [];
    rowsToMove.forEach(function (row) {
      const last = runs[runs.length - 1];
      if (last && last.start + last.count === row) last.count++;
      else runs.push({ start: row, count: 1 });
    });
    let destRow = archive.getLastRow() + 1;
    const needed = destRow + rowsToMove.length - 1;
    if (needed > archive.getMaxRows()) {
      archive.insertRowsAfter(archive.getMaxRows(), needed - archive.getMaxRows());
    }
    runs.forEach(function (run) {
      sheet.getRange(run.start, 1, run.count, NUM_COLS)
        .copyTo(archive.getRange(destRow, 1, run.count, NUM_COLS)); // リンクや書式もそのままコピー
      destRow += run.count;
    });
    SpreadsheetApp.flush();

    // 消す分だけ、先に一番下へ空の行を足して、2行目の書式とプルダウンなどを付け直す
    // （行数が減らないようにするため。先に足しておくと、全部の行を消してしまう心配もない）
    const firstNew = sheet.getMaxRows() + 1;
    sheet.insertRowsAfter(sheet.getMaxRows(), rowsToMove.length);
    const source = sheet.getRange(2, 1, 1, NUM_COLS);
    const target = sheet.getRange(firstNew, 1, rowsToMove.length, NUM_COLS);
    source.copyTo(target, SpreadsheetApp.CopyPasteType.PASTE_FORMAT, false);
    source.copyTo(target, SpreadsheetApp.CopyPasteType.PASTE_DATA_VALIDATION, false);

    // 下の行から消す（上から消すと行番号がずれるため）
    for (let i = runs.length - 1; i >= 0; i--) {
      sheet.deleteRows(runs[i].start, runs[i].count);
    }
    SpreadsheetApp.flush();
  } finally {
    lock.releaseLock();
  }
  ui.alert(rowsToMove.length + ' 行を「' + ARCHIVE_SHEET_NAME + '」シートに移しました。');
}

/** 「投稿済み」シートを返す。なければ見出し・列幅をそろえて作る */
function getOrCreateArchiveSheet_(ss, sheet) {
  let archive = ss.getSheetByName(ARCHIVE_SHEET_NAME);
  if (archive) return archive;
  archive = ss.insertSheet(ARCHIVE_SHEET_NAME);
  sheet.getRange(1, 1, 1, NUM_COLS).copyTo(archive.getRange(1, 1, 1, NUM_COLS));
  for (let c = 1; c <= NUM_COLS; c++) archive.setColumnWidth(c, sheet.getColumnWidth(c));
  archive.setFrozenRows(1);
  return archive;
}

// ===== 画像（Googleドライブ） =====

/** G列のファイル名（カンマ・読点・改行区切り）から、ドライブのファイルを探す */
function findImages_(cellValue) {
  const names = cellValue
    .split(/[,、，\n]/)
    .map(function (s) { return s.trim(); })
    .filter(function (s) { return s !== ''; });
  if (names.length === 0) return [];
  if (names.length > MAX_IMAGES) {
    throw new Error('画像は' + MAX_IMAGES + '枚までです（今は' + names.length + '枚）');
  }

  const folderId = getSetting_('画像フォルダID');
  if (!folderId) throw new Error('「設定」シートに画像フォルダIDが入っていません');
  const folder = DriveApp.getFolderById(folderId);

  return names.map(function (name) {
    const it = folder.getFilesByName(name);
    if (!it.hasNext()) throw new Error('画像フォルダに「' + name + '」が見つかりません');
    const file = it.next();
    if (it.hasNext()) throw new Error('画像フォルダに「' + name + '」という名前のファイルが複数あります');
    return file;
  });
}

// ===== X（旧Twitter） =====

/**
 * X に投稿し、投稿の URL を返す。
 * 認証方式：OAuth 1.0a（ユーザー認証）。必要なキーはスクリプト プロパティに保存。
 */
function postToX_(text, link, images) {
  let body = text.trim();
  if (link) body = body ? body + '\n' + link : link;
  if (!body && images.length === 0) throw new Error('X用本文（D列）が空で、画像もありません');

  const mediaIds = images.map(function (file) { return uploadImageToX_(file); });

  const payload = {};
  if (body) payload.text = body;
  if (mediaIds.length > 0) payload.media = { media_ids: mediaIds };

  const url = 'https://api.x.com/2/tweets';
  const res = UrlFetchApp.fetch(url, {
    method: 'post',
    contentType: 'application/json',
    payload: JSON.stringify(payload),
    headers: { Authorization: xAuthHeader_('POST', url, {}) },
    muteHttpExceptions: true,
  });
  const json = parseResponse_(res, 'X投稿');
  if (!json.data || !json.data.id) throw new Error('投稿IDが返ってきませんでした：' + shorten_(res.getContentText()));
  return 'https://x.com/i/web/status/' + json.data.id;
}

/** 画像を X にアップロードし、media_id を返す */
function uploadImageToX_(file) {
  const blob = file.getBlob();
  if (blob.getBytes().length > X_MAX_IMAGE_BYTES) {
    throw new Error('「' + file.getName() + '」が5MBを超えているため X に投稿できません');
  }
  const url = 'https://api.x.com/2/media/upload';
  const res = UrlFetchApp.fetch(url, {
    method: 'post',
    payload: { media: blob, media_category: 'tweet_image' }, // multipart/form-data で送られる
    headers: { Authorization: xAuthHeader_('POST', url, {}) },
    muteHttpExceptions: true,
  });
  const json = parseResponse_(res, 'X画像アップロード（' + file.getName() + '）');
  const id = (json.data && json.data.id) || json.media_id_string;
  if (!id) throw new Error('画像IDが返ってきませんでした：' + shorten_(res.getContentText()));
  return String(id);
}

/** OAuth 1.0a の Authorization ヘッダーを作る */
function xAuthHeader_(method, url, queryParams) {
  const props = PropertiesService.getScriptProperties();
  const consumerKey = requireProp_(props, 'X_API_KEY');
  const consumerSecret = requireProp_(props, 'X_API_KEY_SECRET');
  const token = requireProp_(props, 'X_ACCESS_TOKEN');
  const tokenSecret = requireProp_(props, 'X_ACCESS_TOKEN_SECRET');

  const oauth = {
    oauth_consumer_key: consumerKey,
    oauth_nonce: Utilities.getUuid().replace(/-/g, ''),
    oauth_signature_method: 'HMAC-SHA1',
    oauth_timestamp: String(Math.floor(Date.now() / 1000)),
    oauth_token: token,
    oauth_version: '1.0',
  };
  const all = Object.assign({}, oauth, queryParams || {});
  const paramString = Object.keys(all).sort().map(function (k) {
    return pct_(k) + '=' + pct_(all[k]);
  }).join('&');
  const baseString = method.toUpperCase() + '&' + pct_(url) + '&' + pct_(paramString);
  const signingKey = pct_(consumerSecret) + '&' + pct_(tokenSecret);
  const signature = Utilities.base64Encode(
    Utilities.computeHmacSignature(Utilities.MacAlgorithm.HMAC_SHA_1, baseString, signingKey)
  );
  oauth.oauth_signature = signature;
  return 'OAuth ' + Object.keys(oauth).sort().map(function (k) {
    return pct_(k) + '="' + pct_(oauth[k]) + '"';
  }).join(', ');
}

/** OAuth 用の URL エンコード（RFC 3986） */
function pct_(s) {
  return encodeURIComponent(String(s)).replace(/[!'()*]/g, function (c) {
    return '%' + c.charCodeAt(0).toString(16).toUpperCase();
  });
}

// ===== Instagram =====

/**
 * Instagram に投稿し、投稿の URL を返す。
 * 1枚なら通常の画像投稿、2〜4枚ならカルーセル投稿。
 * Instagram は画像を「誰でも開ける URL」から取りに来るため、
 * 投稿の間だけ画像を「リンクを知っている全員が閲覧可」にし、終わったら元に戻す。
 */
function postToInstagram_(caption, images) {
  if (images.length === 0) throw new Error('Instagram は画像が必須です（G列に画像ファイル名を入れてください）');
  images.forEach(function (file) {
    if (file.getMimeType() !== 'image/jpeg') {
      throw new Error('「' + file.getName() + '」が JPEG ではありません。Instagram は JPEG 画像のみ対応です');
    }
    if (file.getSize() > IG_MAX_IMAGE_BYTES) {
      throw new Error('「' + file.getName() + '」が8MBを超えています');
    }
  });

  const props = PropertiesService.getScriptProperties();
  const igUserId = requireProp_(props, 'IG_USER_ID');
  const token = requireProp_(props, 'IG_ACCESS_TOKEN');
  const base = 'https://graph.facebook.com/' + GRAPH_API_VERSION + '/';

  // 共有設定を一時的に変更（終わったら必ず元に戻す）
  const originals = images.map(function (file) {
    return { file: file, access: file.getSharingAccess(), permission: file.getSharingPermission() };
  });
  try {
    images.forEach(function (file) {
      file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
    });

    let creationId;
    if (images.length === 1) {
      creationId = igPost_(base + igUserId + '/media', {
        image_url: imagePublicUrl_(images[0]),
        caption: caption,
        access_token: token,
      }, 'Instagram投稿の準備').id;
    } else {
      const childIds = images.map(function (file) {
        const childId = igPost_(base + igUserId + '/media', {
          image_url: imagePublicUrl_(file),
          is_carousel_item: 'true',
          access_token: token,
        }, 'Instagram画像の準備（' + file.getName() + '）').id;
        waitForIgContainer_(base, childId, token);
        return childId;
      });
      creationId = igPost_(base + igUserId + '/media', {
        media_type: 'CAROUSEL',
        children: childIds.join(','),
        caption: caption,
        access_token: token,
      }, 'Instagramカルーセル投稿の準備').id;
    }

    waitForIgContainer_(base, creationId, token);
    const mediaId = igPost_(base + igUserId + '/media_publish', {
      creation_id: creationId,
      access_token: token,
    }, 'Instagram公開').id;

    // 投稿の URL を取得（取れなくても投稿自体は成功している）
    try {
      const res = UrlFetchApp.fetch(base + mediaId + '?fields=permalink&access_token=' + encodeURIComponent(token), { muteHttpExceptions: true });
      const json = JSON.parse(res.getContentText());
      if (json.permalink) return json.permalink;
    } catch (e) {
      console.log('permalink の取得に失敗：' + e.message);
    }
    return '投稿ID ' + mediaId;
  } finally {
    originals.forEach(function (o) {
      try {
        o.file.setSharing(o.access, o.permission);
      } catch (e) {
        console.log('共有設定を元に戻せませんでした（' + o.file.getName() + '）：' + e.message);
      }
    });
  }
}

/** Instagram 用の画像 URL を作る（形式は「設定」シートで変更可能） */
function imagePublicUrl_(file) {
  const template = getSetting_('Instagram用画像URLの形式') || 'https://drive.google.com/uc?export=download&id={id}';
  return template.replace('{id}', file.getId());
}

function igPost_(url, params, label) {
  const res = UrlFetchApp.fetch(url, {
    method: 'post',
    payload: params, // application/x-www-form-urlencoded で送られる
    muteHttpExceptions: true,
  });
  const json = parseResponse_(res, label);
  if (!json.id) throw new Error(label + 'でIDが返ってきませんでした：' + shorten_(res.getContentText()));
  return json;
}

/** コンテナ（投稿の下準備）が完了するまで待つ */
function waitForIgContainer_(base, containerId, token) {
  for (let i = 0; i < 10; i++) {
    const res = UrlFetchApp.fetch(
      base + containerId + '?fields=status_code&access_token=' + encodeURIComponent(token),
      { muteHttpExceptions: true }
    );
    const json = parseResponse_(res, 'Instagramの準備状況の確認');
    if (json.status_code === 'FINISHED') return;
    if (json.status_code === 'ERROR' || json.status_code === 'EXPIRED') {
      throw new Error('Instagram側で画像の準備に失敗しました（状態：' + json.status_code + '）。画像URLの形式や画像の形式を確認してください');
    }
    Utilities.sleep(3000);
  }
  throw new Error('Instagram側の画像の準備が30秒以内に終わりませんでした');
}

// ===== 接続テスト =====

/** X のキーが正しいか確認する（自分のアカウント情報を1回読み込みます。少額の料金がかかる場合があります） */
function testX() {
  const url = 'https://api.x.com/2/users/me';
  const res = UrlFetchApp.fetch(url, {
    method: 'get',
    headers: { Authorization: xAuthHeader_('GET', url, {}) },
    muteHttpExceptions: true,
  });
  try {
    const json = parseResponse_(res, 'X接続テスト');
    notify_('X に接続できました。アカウント：@' + (json.data && json.data.username));
  } catch (e) {
    notify_('X に接続できませんでした。\n' + e.message);
  }
}

/** Instagram のトークンが正しいか確認する */
function testInstagram() {
  const props = PropertiesService.getScriptProperties();
  try {
    const igUserId = requireProp_(props, 'IG_USER_ID');
    const token = requireProp_(props, 'IG_ACCESS_TOKEN');
    const res = UrlFetchApp.fetch(
      'https://graph.facebook.com/' + GRAPH_API_VERSION + '/' + igUserId + '?fields=username&access_token=' + encodeURIComponent(token),
      { muteHttpExceptions: true }
    );
    const json = parseResponse_(res, 'Instagram接続テスト');
    notify_('Instagram に接続できました。アカウント：@' + json.username);
  } catch (e) {
    notify_('Instagram に接続できませんでした。\n' + e.message);
  }
}

// ===== 無料期間 =====

/** 日付を「1970年1月1日から何日目か」の数にする（日付の引き算をかんたんにするため） */
function dayNumber_(ymd) {
  const p = String(ymd).split('-').map(Number);
  return Math.round(Date.UTC(p[0], p[1] - 1, p[2]) / 86400000);
}

/** 「何日目か」の数を「1月16日」のような文字にする */
function dayLabel_(dayNumber) {
  return Utilities.formatDate(new Date(dayNumber * 86400000), 'UTC', 'M月d日');
}

function todayYmd_() {
  return Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd');
}

/** スクリプト プロパティの名前。スプシのIDを付けるので、コピーしたスプシでは別の記録になる */
function trialKey_() {
  return TRIAL_START_KEY + SpreadsheetApp.getActiveSpreadsheet().getId();
}

/**
 * 無料期間の今の状態を返す（記録はしない）
 * started：使い始めているか、expired：期限を過ぎたか、daysLeft：今日をふくめて残り何日か、lastDay：最後の日
 */
function getTrialInfo_() {
  const start = PropertiesService.getScriptProperties().getProperty(trialKey_());
  if (!start) return { started: false, expired: false };
  const lastDay = dayNumber_(start) + TRIAL_DAYS - 1;
  const today = dayNumber_(todayYmd_());
  return {
    started: true,
    start: start,
    lastDay: lastDay,
    daysLeft: lastDay - today + 1,
    expired: today > lastDay,
  };
}

/** まだ使い始めていなければ、今日を使い始めた日として記録する */
function startTrialIfNeeded_() {
  const props = PropertiesService.getScriptProperties();
  if (!props.getProperty(trialKey_())) {
    props.setProperty(trialKey_(), todayYmd_());
  }
  return getTrialInfo_();
}

function trialText_(trial) {
  if (!trial.started) {
    return '無料期間：' + TRIAL_DAYS + '日間（はじめて投稿のチェックが動いた日から数えます）';
  }
  if (trial.expired) return TRIAL_END_MESSAGE;
  return '無料期間：あと' + trial.daysLeft + '日（' + dayLabel_(trial.lastDay) + 'の終わりまで）';
}

/** 「投稿予定」シートの K1 に、無料期間の残りを書く */
function updateTrialNotice_(trial) {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_NAME);
  if (!sheet) return;
  const cell = sheet.getRange(TRIAL_NOTICE_CELL);
  const text = trialText_(trial);
  if (cell.getDisplayValue() !== text) cell.setValue(text);
}

/** メニュー「無料期間の残りを確認」 */
function showTrialStatus() {
  const trial = getTrialInfo_();
  updateTrialNotice_(trial);
  notify_(trialText_(trial));
}

/**
 * 【テスト用】使い始めた日を 13 日前にする（今日が 14 日目＝最後の日になる。まだ投稿できる）
 * Apps Script の画面で、関数を選んで「実行」します。メニューには出しません。
 */
function testTrialLastDay() {
  setTrialStartDaysAgo_(TRIAL_DAYS - 1);
}

/**
 * 【テスト用】使い始めた日を 14 日前にする（今日が 15 日目になり、期限切れになる）
 * Apps Script の画面で、関数を選んで「実行」します。メニューには出しません。
 */
function testTrialExpired() {
  setTrialStartDaysAgo_(TRIAL_DAYS);
}

function setTrialStartDaysAgo_(days) {
  const start = Utilities.formatDate(new Date(Date.now() - days * 86400000), Session.getScriptTimeZone(), 'yyyy-MM-dd');
  PropertiesService.getScriptProperties().setProperty(trialKey_(), start);
  const trial = getTrialInfo_();
  updateTrialNotice_(trial);
  console.log('使い始めた日を ' + start + ' にしました。今の状態：' + trialText_(trial));
}

// ===== 共通の小さな関数 =====

function parseResponse_(res, label) {
  const code = res.getResponseCode();
  const text = res.getContentText();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch (e) {
    // JSON でない応答
  }
  if (code < 200 || code >= 300 || (json && json.error)) {
    throw new Error(label + 'に失敗（HTTP ' + code + '）：' + shorten_(text));
  }
  if (!json) throw new Error(label + 'の応答を読み取れませんでした：' + shorten_(text));
  return json;
}

function shorten_(text) {
  text = String(text);
  return text.length > 300 ? text.slice(0, 300) + '…' : text;
}

function requireProp_(props, key) {
  const v = props.getProperty(key);
  if (!v) throw new Error('スクリプト プロパティ「' + key + '」が設定されていません');
  return v.trim();
}

/** 「設定」シートの A列の項目名に対応する B列の値を返す */
function getSetting_(label) {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SETTINGS_SHEET_NAME);
  if (!sheet) return '';
  const values = sheet.getRange(1, 1, Math.max(sheet.getLastRow(), 1), 2).getDisplayValues();
  for (let i = 0; i < values.length; i++) {
    if (String(values[i][0]).trim() === label) return String(values[i][1]).trim();
  }
  return '';
}

/** 画面から実行したときはポップアップ、自動実行のときはログに出す */
function notify_(message) {
  try {
    SpreadsheetApp.getUi().alert(message);
  } catch (e) {
    console.log(message);
  }
}
