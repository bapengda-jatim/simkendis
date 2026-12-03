/**
 * ============================================================================
 * SIMKENDIS BAPENGDA JATIM - GOOGLE APPS SCRIPT BRIDGE (Code.gs)
 * ============================================================================
 * Fungsi:
 * 1. Cadangan Database Real-time & Penuh di Google Spreadsheet (8 Sheet entitas).
 * 2. Cadangan Snapshot Database (.json) & Penyimpanan Lampiran di Google Drive.
 * 3. Pemulihan (Restore / Pull) data kembali ke aplikasi web SIMKENDIS.
 *
 * Cara Pasang Cepat:
 * 1. Buka https://script.google.com -> Proyek Baru (atau dari Google Sheets:
 *    Ekstensi -> Apps Script).
 * 2. Hapus kode bawaan lalu tempel seluruh isi file Code.gs ini.
 * 3. (Opsional) Isi SECRET_TOKEN di bawah jika ingin memakai token keamanan.
 * 4. Klik Terapkan (Deploy) -> Deployment Baru (New deployment):
 *    - Jenis: Aplikasi Web (Web app)
 *    - Jalankan sebagai (Execute as): Saya (Me)
 *    - Yang memiliki akses (Who has access): Siapa saja (Anyone)
 * 5. Salin URL Web App (/exec) dan tempel di menu Pengaturan SIMKENDIS.
 * ============================================================================
 */

const CONFIG = {
  // Opsional: Samakan dengan kolom "Secret Token Keamanan" di Pengaturan SIMKENDIS.
  // Biarkan kosong '' jika tidak menggunakan token.
  SECRET_TOKEN: '',

  // Opsional: Isi ID Spreadsheet jika ingin menargetkan file Spreadsheet tertentu.
  // Jika kosong '', skrip akan memakai Spreadsheet aktif (jika bound) atau
  // otomatis membuat file Spreadsheet baru bernama SPREADSHEET_NAME.
  SPREADSHEET_ID: '',
  SPREADSHEET_NAME: 'SIMKENDIS_Database_Backup_Bapengda',

  // Opsional: Isi ID Folder Google Drive tujuan.
  // Jika kosong '', skrip akan otomatis membuat folder DRIVE_FOLDER_NAME.
  DRIVE_FOLDER_ID: '',
  DRIVE_FOLDER_NAME: 'SIMKENDIS_Backup_Bapengda_Jatim',

  // Maksimal jumlah file backup JSON yang disimpan di Drive (0 = tidak dibatasi)
  MAX_DRIVE_JSON_BACKUPS: 30
};

const ENTITY_SCHEMAS = {
  Users: ['id', 'name', 'email', 'role', 'phone', 'nip', 'status', 'authMethod', 'createdAt'],
  Cars: ['id', 'plate', 'brand', 'model', 'year', 'color', 'type', 'status', 'notes', 'createdAt'],
  Guests: ['id', 'name', 'titleOrAgency', 'phone', 'notes', 'createdAt'],
  Reservations: ['id', 'carId', 'driverId', 'guestId', 'guestName', 'guestDetail', 'pickupLocation', 'airlineName', 'departureTime', 'arrivalTime', 'destination', 'purpose', 'startDate', 'endDate', 'status', 'endOdometer', 'notifRead', 'createdAt'],
  Taxes: ['id', 'carId', 'driverId', 'taxDate', 'expiryDate', 'amount', 'notes', 'attachmentName', 'attachmentStorage', 'attachmentUrl', 'createdAt'],
  Fuels: ['id', 'carId', 'driverId', 'reservationId', 'date', 'liters', 'cost', 'odometer', 'station', 'attachmentName', 'attachmentStorage', 'attachmentUrl', 'createdAt'],
  Services: ['id', 'carId', 'driverId', 'date', 'workshop', 'description', 'cost', 'odometer', 'attachmentName', 'attachmentStorage', 'attachmentUrl', 'createdAt']
};

const ALL_ENTITIES = Object.keys(ENTITY_SCHEMAS);
const MAX_SHEET_CELL_LEN = 45000;

function doGet(e) {
  try {
    const action = (e && e.parameter && e.parameter.action) ? String(e.parameter.action) : 'status';
    if (action === 'ping') {
      const token = (e && e.parameter && e.parameter.token) ? String(e.parameter.token) : '';
      verifyToken_(token);
      return jsonResponse_(handlePing_());
    }
    return jsonResponse_({
      ok: true,
      service: 'SIMKENDIS Google Apps Script Bridge',
      status: 'online',
      timestamp: new Date().toISOString()
    });
  } catch (err) {
    return jsonResponse_({ ok: false, message: err.message || String(err) });
  }
}

function doPost(e) {
  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(25000);
  } catch (lockErr) {
    return jsonResponse_({
      ok: false,
      message: 'Server Google Apps Script sedang sibuk memproses permintaan lain. Silakan coba lagi.'
    });
  }

  try {
    const rawBody = (e && e.postData && e.postData.contents) ? e.postData.contents : '{}';
    const req = JSON.parse(rawBody);
    const action = String(req.action || '').trim();
    const token = String(req.token || '').trim();
    const payload = req.payload || {};

    verifyToken_(token);

    let result;
    switch (action) {
      case 'ping':
        result = handlePing_();
        break;
      case 'syncRecord':
        result = handleSyncRecord_(payload);
        break;
      case 'deleteRecord':
        result = handleDeleteRecord_(payload);
        break;
      case 'syncSettings':
        result = handleSyncSettings_(payload);
        break;
      case 'syncAll':
        result = handleSyncAll_(payload);
        break;
      case 'pullAll':
        result = handlePullAll_();
        break;
      case 'uploadAttachment':
        result = handleUploadAttachment_(payload);
        break;
      case 'backupToDrive':
        result = handleBackupToDrive_(payload);
        break;
      case 'listDriveBackups':
        result = handleListDriveBackups_();
        break;
      case 'restoreFromDrive':
        result = handleRestoreFromDrive_(payload);
        break;
      default:
        result = { ok: false, message: 'Aksi tidak dikenal: ' + action };
    }

    return jsonResponse_(result);
  } catch (err) {
    return jsonResponse_({ ok: false, message: err.message || String(err) });
  } finally {
    try { lock.releaseLock(); } catch (e2) {}
  }
}

function verifyToken_(incomingToken) {
  const expected = String(
    CONFIG.SECRET_TOKEN ||
    PropertiesService.getScriptProperties().getProperty('SECRET_TOKEN') ||
    ''
  ).trim();
  if (expected && String(incomingToken || '').trim() !== expected) {
    throw new Error('Secret Token keamanan tidak sesuai dengan Code.gs.');
  }
}

function jsonResponse_(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

/* ============================================================================
 * GOOGLE DRIVE HELPERS
 * ============================================================================ */

function getOrCreateRootDriveFolder_() {
  const props = PropertiesService.getScriptProperties();
  let folderId = String(CONFIG.DRIVE_FOLDER_ID || props.getProperty('DRIVE_FOLDER_ID') || '').trim();

  if (folderId) {
    try {
      const existing = DriveApp.getFolderById(folderId);
      if (existing && !existing.isTrashed()) {
        return existing;
      }
    } catch (e) {}
  }

  const iter = DriveApp.getFoldersByName(CONFIG.DRIVE_FOLDER_NAME);
  if (iter.hasNext()) {
    const found = iter.next();
    props.setProperty('DRIVE_FOLDER_ID', found.getId());
    return found;
  }

  const created = DriveApp.createFolder(CONFIG.DRIVE_FOLDER_NAME);
  props.setProperty('DRIVE_FOLDER_ID', created.getId());
  return created;
}

function getOrCreateSubFolder_(parentFolder, subName) {
  const iter = parentFolder.getFoldersByName(subName);
  if (iter.hasNext()) {
    return iter.next();
  }
  return parentFolder.createFolder(subName);
}

function setFileViewPermissionSafe_(file) {
  try {
    file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
  } catch (e) {
    // Abaikan jika kebijakan Google Workspace membatasi sharing publik
  }
}

/* ============================================================================
 * GOOGLE SPREADSHEET HELPERS
 * ============================================================================ */

function getOrCreateSpreadsheet_() {
  const props = PropertiesService.getScriptProperties();

  // 1. Cek jika ID dikonfigurasi manual atau tersimpan di ScriptProperties
  const savedId = String(CONFIG.SPREADSHEET_ID || props.getProperty('SPREADSHEET_ID') || '').trim();
  if (savedId) {
    try {
      const ssById = SpreadsheetApp.openById(savedId);
      if (ssById) return ssById;
    } catch (e) {}
  }

  // 2. Cek jika script menempel langsung pada Google Spreadsheet (container-bound)
  try {
    const activeSs = SpreadsheetApp.getActiveSpreadsheet();
    if (activeSs) {
      props.setProperty('SPREADSHEET_ID', activeSs.getId());
      return activeSs;
    }
  } catch (e) {}

  // 3. Cari di dalam root folder Drive atau buat baru
  const rootFolder = getOrCreateRootDriveFolder_();
  const files = rootFolder.getFilesByName(CONFIG.SPREADSHEET_NAME);
  while (files.hasNext()) {
    const file = files.next();
    if (file.getMimeType() === MimeType.GOOGLE_SHEETS && !file.isTrashed()) {
      props.setProperty('SPREADSHEET_ID', file.getId());
      return SpreadsheetApp.openById(file.getId());
    }
  }

  const newSs = SpreadsheetApp.create(CONFIG.SPREADSHEET_NAME);
  const ssFile = DriveApp.getFileById(newSs.getId());
  try {
    rootFolder.addFile(ssFile);
    DriveApp.getRootFolder().removeFile(ssFile);
  } catch (e) {
    try { ssFile.moveTo(rootFolder); } catch (e2) {}
  }
  props.setProperty('SPREADSHEET_ID', newSs.getId());
  return newSs;
}

function getHeadersForEntity_(entity) {
  const base = ENTITY_SCHEMAS[entity] || ['id', 'createdAt'];
  return base.concat(['_updatedAt', '_rawJson']);
}

function ensureSheetWithHeaders_(ss, sheetName, headers) {
  let sheet = ss.getSheetByName(sheetName);
  if (!sheet) {
    sheet = ss.insertSheet(sheetName);
  }
  const lastCol = sheet.getLastColumn();
  if (sheet.getLastRow() === 0 || lastCol < headers.length) {
    const headerRange = sheet.getRange(1, 1, 1, headers.length);
    headerRange.setValues([headers]);
    headerRange.setBackground('#1e3a8a');
    headerRange.setFontColor('#ffffff');
    headerRange.setFontWeight('bold');
    sheet.setFrozenRows(1);
  }
  return sheet;
}

function ensureAllSheets_(ss) {
  ALL_ENTITIES.forEach(function (entity) {
    ensureSheetWithHeaders_(ss, entity, getHeadersForEntity_(entity));
  });
  ensureSheetWithHeaders_(ss, 'Settings', ['key', 'value', 'updatedAt']);
  ensureSheetWithHeaders_(ss, '_SyncLog', ['timestamp', 'action', 'detail']);

  // Hapus sheet default 'Sheet1' jika kosong dan sudah ada sheet SIMKENDIS
  const defaultSheet = ss.getSheetByName('Sheet1');
  if (defaultSheet && ss.getSheets().length > 1 && defaultSheet.getLastRow() === 0) {
    try { ss.deleteSheet(defaultSheet); } catch (e) {}
  }
}

function sanitizeRecordForSheet_(entity, record) {
  const copy = JSON.parse(JSON.stringify(record || {}));

  // Jika ada lampiran base64 inline (bukan URL Drive), offload ke Drive agar tidak melebihi batas 50.000 karakter sel Sheets
  if (copy.attachmentUrl && String(copy.attachmentUrl).indexOf('data:') === 0) {
    if (String(copy.attachmentUrl).length > MAX_SHEET_CELL_LEN) {
      try {
        const match = String(copy.attachmentUrl).match(/^data:([^;]+);base64,(.*)$/);
        if (match) {
          const mime = match[1] || 'application/octet-stream';
          const ext = mime.indexOf('pdf') !== -1 ? 'pdf' : (mime.indexOf('png') !== -1 ? 'png' : 'jpg');
          const catMap = { Taxes: 'Pajak', Fuels: 'BBM', Services: 'Service' };
          const uploaded = handleUploadAttachment_({
            base64: copy.attachmentUrl,
            fileName: copy.attachmentName || (entity + '_' + (copy.id || Date.now()) + '.' + ext),
            mimeType: mime,
            category: catMap[entity] || 'Lainnya'
          });
          if (uploaded && uploaded.ok && uploaded.url) {
            copy.attachmentUrl = uploaded.url;
            copy.attachmentDriveId = uploaded.fileId;
            copy.attachmentStorage = 'gdrive';
          } else {
            copy.attachmentUrl = '[LAMPIRAN_TERSIMPAN_DI_FIRESTORE]';
          }
        }
      } catch (e) {
        copy.attachmentUrl = '[LAMPIRAN_TERLALU_BESAR_UNTUK_SHEETS]';
      }
    }
  }

  return copy;
}

function recordToRow_(entity, record, headers) {
  const safeRec = sanitizeRecordForSheet_(entity, record);
  const nowIso = new Date().toISOString();
  let rawJson = JSON.stringify(safeRec);
  if (rawJson.length > MAX_SHEET_CELL_LEN) {
    const trimmed = Object.assign({}, safeRec);
    if (trimmed.attachmentUrl && String(trimmed.attachmentUrl).indexOf('data:') === 0) {
      trimmed.attachmentUrl = '';
    }
    rawJson = JSON.stringify(trimmed);
  }

  return headers.map(function (col) {
    if (col === '_updatedAt') return nowIso;
    if (col === '_rawJson') return rawJson;
    const val = safeRec[col];
    if (val === undefined || val === null) return '';
    if (typeof val === 'boolean' || typeof val === 'number') return val;
    if (typeof val === 'object') return JSON.stringify(val);
    const str = String(val);
    return str.length > MAX_SHEET_CELL_LEN ? str.slice(0, MAX_SHEET_CELL_LEN) : str;
  });
}

function rowToRecord_(headers, row) {
  const rawIdx = headers.indexOf('_rawJson');
  if (rawIdx !== -1 && row[rawIdx]) {
    try {
      const parsed = JSON.parse(String(row[rawIdx]));
      if (parsed && typeof parsed === 'object' && parsed.id) {
        return parsed;
      }
    } catch (e) {}
  }

  const obj = {};
  headers.forEach(function (col, idx) {
    if (col === '_updatedAt' || col === '_rawJson') return;
    const val = row[idx];
    if (val !== '' && val !== undefined && val !== null) {
      obj[col] = val;
    }
  });
  return obj.id ? obj : null;
}

function appendSyncLog_(ss, action, detail) {
  try {
    const logSheet = ensureSheetWithHeaders_(ss, '_SyncLog', ['timestamp', 'action', 'detail']);
    logSheet.appendRow([new Date().toISOString(), String(action || ''), String(detail || '')]);
    const maxRows = 300;
    const lastRow = logSheet.getLastRow();
    if (lastRow > maxRows + 1) {
      logSheet.deleteRows(2, lastRow - maxRows - 1);
    }
  } catch (e) {}
}

/* ============================================================================
 * ACTION HANDLERS
 * ============================================================================ */

function handlePing_() {
  const folder = getOrCreateRootDriveFolder_();
  const ss = getOrCreateSpreadsheet_();
  ensureAllSheets_(ss);
  const backupFolder = getOrCreateSubFolder_(folder, 'Backup_Database_JSON');
  let backupCount = 0;
  const files = backupFolder.getFiles();
  while (files.hasNext()) {
    const f = files.next();
    if (!f.isTrashed() && /\.json$/i.test(f.getName())) backupCount++;
  }
  appendSyncLog_(ss, 'ping', 'Koneksi terverifikasi');

  return {
    ok: true,
    spreadsheetId: ss.getId(),
    spreadsheetName: ss.getName(),
    spreadsheetUrl: ss.getUrl(),
    driveFolderId: folder.getId(),
    driveFolderName: folder.getName(),
    driveFolderUrl: folder.getUrl(),
    backupCount: backupCount,
    message: 'Koneksi Google Spreadsheet & Google Drive berhasil diverifikasi.'
  };
}

function handleSyncRecord_(payload) {
  const entity = String(payload.entity || '').trim();
  const record = payload.record;
  if (!ENTITY_SCHEMAS[entity]) {
    return { ok: false, message: 'Entitas tidak valid: ' + entity };
  }
  if (!record || !record.id) {
    return { ok: false, message: 'Data record harus memiliki ID.' };
  }

  const ss = getOrCreateSpreadsheet_();
  const headers = getHeadersForEntity_(entity);
  const sheet = ensureSheetWithHeaders_(ss, entity, headers);
  const rowValues = recordToRow_(entity, record, headers);
  const lastRow = sheet.getLastRow();

  if (lastRow > 1) {
    const ids = sheet.getRange(2, 1, lastRow - 1, 1).getValues();
    for (let i = 0; i < ids.length; i++) {
      if (String(ids[i][0]) === String(record.id)) {
        sheet.getRange(i + 2, 1, 1, headers.length).setValues([rowValues]);
        return { ok: true, updated: true, id: record.id, spreadsheetUrl: ss.getUrl() };
      }
    }
  }

  sheet.appendRow(rowValues);
  return { ok: true, created: true, id: record.id, spreadsheetUrl: ss.getUrl() };
}

function handleDeleteRecord_(payload) {
  const entity = String(payload.entity || '').trim();
  const id = String(payload.id || '').trim();
  if (!ENTITY_SCHEMAS[entity] || !id) {
    return { ok: false, message: 'Parameter entitas atau ID tidak valid.' };
  }

  const ss = getOrCreateSpreadsheet_();
  const sheet = ss.getSheetByName(entity);
  if (!sheet || sheet.getLastRow() <= 1) {
    return { ok: true, deleted: false };
  }

  const ids = sheet.getRange(2, 1, sheet.getLastRow() - 1, 1).getValues();
  for (let i = ids.length - 1; i >= 0; i--) {
    if (String(ids[i][0]) === id) {
      sheet.deleteRow(i + 2);
      return { ok: true, deleted: true, id: id };
    }
  }
  return { ok: true, deleted: false };
}

function handleSyncSettings_(payload) {
  const settings = payload.settings || {};
  const ss = getOrCreateSpreadsheet_();
  const sheet = ensureSheetWithHeaders_(ss, 'Settings', ['key', 'value', 'updatedAt']);
  const nowIso = new Date().toISOString();

  const keys = Object.keys(settings);
  const rows = keys.map(function (k) {
    const v = settings[k];
    const encoded = (typeof v === 'boolean' || typeof v === 'number') ? String(v) : (typeof v === 'object' ? JSON.stringify(v) : String(v || ''));
    return [k, encoded, nowIso];
  });
  rows.push(['_rawJson', JSON.stringify(settings), nowIso]);

  if (sheet.getLastRow() > 1) {
    sheet.getRange(2, 1, sheet.getLastRow() - 1, 3).clearContent();
  }
  if (rows.length > 0) {
    sheet.getRange(2, 1, rows.length, 3).setValues(rows);
  }
  return { ok: true, spreadsheetUrl: ss.getUrl() };
}

function handleSyncAll_(payload) {
  const cols = payload.collections || {};
  const folder = getOrCreateRootDriveFolder_();
  const ss = getOrCreateSpreadsheet_();
  ensureAllSheets_(ss);

  let totalRows = 0;
  ALL_ENTITIES.forEach(function (entity) {
    const items = Array.isArray(cols[entity]) ? cols[entity] : [];
    const headers = getHeadersForEntity_(entity);
    const sheet = ensureSheetWithHeaders_(ss, entity, headers);

    const existingRows = sheet.getLastRow();
    if (existingRows > 1) {
      sheet.getRange(2, 1, existingRows - 1, Math.max(sheet.getLastColumn(), headers.length)).clearContent();
    }

    if (items.length > 0) {
      const matrix = items
        .filter(function (item) { return item && item.id; })
        .map(function (item) { return recordToRow_(entity, item, headers); });
      if (matrix.length > 0) {
        sheet.getRange(2, 1, matrix.length, headers.length).setValues(matrix);
        totalRows += matrix.length;
      }
    }
  });

  if (cols.Settings && typeof cols.Settings === 'object') {
    handleSyncSettings_({ settings: cols.Settings });
  }

  let driveBackup = null;
  if (payload.alsoBackupDrive) {
    driveBackup = handleBackupToDrive_({
      collections: cols,
      exportedBy: payload.exportedBy || 'Admin SIMKENDIS'
    });
  }

  appendSyncLog_(ss, 'syncAll', 'Sinkronisasi ' + totalRows + ' baris data ke Google Sheets');

  return {
    ok: true,
    totalRows: totalRows,
    spreadsheetName: ss.getName(),
    spreadsheetUrl: ss.getUrl(),
    driveFolderName: folder.getName(),
    driveFolderUrl: folder.getUrl(),
    driveBackup: driveBackup,
    message: 'Berhasil menyinkronkan ' + totalRows + ' baris data ke Google Spreadsheet' + (driveBackup && driveBackup.ok ? ' & Google Drive!' : '!')
  };
}

function handlePullAll_() {
  const folder = getOrCreateRootDriveFolder_();
  const ss = getOrCreateSpreadsheet_();
  ensureAllSheets_(ss);

  const collections = {};
  ALL_ENTITIES.forEach(function (entity) {
    const sheet = ss.getSheetByName(entity);
    const headers = getHeadersForEntity_(entity);
    if (!sheet || sheet.getLastRow() <= 1) {
      collections[entity] = [];
      return;
    }
    const lastRow = sheet.getLastRow();
    const lastCol = Math.max(sheet.getLastColumn(), headers.length);
    const sheetHeaders = sheet.getRange(1, 1, 1, lastCol).getValues()[0].map(String);
    const dataRows = sheet.getRange(2, 1, lastRow - 1, lastCol).getValues();

    const parsed = [];
    dataRows.forEach(function (row) {
      const rec = rowToRecord_(sheetHeaders, row);
      if (rec) parsed.push(rec);
    });
    collections[entity] = parsed;
  });

  // Baca Settings
  const setSheet = ss.getSheetByName('Settings');
  let settingsObj = {};
  if (setSheet && setSheet.getLastRow() > 1) {
    const setRows = setSheet.getRange(2, 1, setSheet.getLastRow() - 1, 2).getValues();
    let rawSettings = null;
    setRows.forEach(function (r) {
      const k = String(r[0] || '').trim();
      const v = r[1];
      if (!k) return;
      if (k === '_rawJson' && v) {
        try { rawSettings = JSON.parse(String(v)); } catch (e) {}
      } else {
        if (v === 'true') settingsObj[k] = true;
        else if (v === 'false') settingsObj[k] = false;
        else settingsObj[k] = v;
      }
    });
    if (rawSettings && typeof rawSettings === 'object') {
      settingsObj = Object.assign({}, settingsObj, rawSettings);
    }
  }
  collections.Settings = settingsObj;

  return {
    ok: true,
    collections: collections,
    spreadsheetUrl: ss.getUrl(),
    driveFolderUrl: folder.getUrl(),
    message: 'Data berhasil ditarik dari Google Spreadsheet.'
  };
}

function handleUploadAttachment_(payload) {
  const base64Input = String(payload.base64 || '');
  if (!base64Input) {
    return { ok: false, message: 'Data lampiran kosong.' };
  }

  let mimeType = String(payload.mimeType || 'application/octet-stream');
  let pureBase64 = base64Input;
  const dataUriMatch = base64Input.match(/^data:([^;]+);base64,(.*)$/);
  if (dataUriMatch) {
    mimeType = dataUriMatch[1] || mimeType;
    pureBase64 = dataUriMatch[2] || '';
  }

  const rawName = String(payload.fileName || ('lampiran_' + Date.now())).replace(/[\\/:*?"<>|]/g, '_');
  const category = String(payload.category || 'Lainnya').trim();
  const subFolderMap = {
    Pajak: 'Lampiran_Pajak',
    BBM: 'Lampiran_BBM',
    Service: 'Lampiran_Service'
  };
  const subName = subFolderMap[category] || 'Lampiran_Lainnya';

  const rootFolder = getOrCreateRootDriveFolder_();
  const targetFolder = getOrCreateSubFolder_(rootFolder, subName);

  const bytes = Utilities.base64Decode(pureBase64);
  const blob = Utilities.newBlob(bytes, mimeType, rawName);
  const file = targetFolder.createFile(blob);
  setFileViewPermissionSafe_(file);

  return {
    ok: true,
    fileId: file.getId(),
    fileName: file.getName(),
    url: file.getUrl(),
    folderUrl: targetFolder.getUrl(),
    driveFolderUrl: rootFolder.getUrl()
  };
}

function handleBackupToDrive_(payload) {
  const cols = payload.collections || {};
  const rootFolder = getOrCreateRootDriveFolder_();
  const backupFolder = getOrCreateSubFolder_(rootFolder, 'Backup_Database_JSON');
  const now = new Date();
  const stamp = Utilities.formatDate(now, Session.getScriptTimeZone() || 'Asia/Jakarta', 'yyyy-MM-dd_HHmmss');
  const fileName = 'Backup_SIMKENDIS_Bapengda_' + stamp + '.json';

  const backupDoc = {
    app: 'SIMKENDIS - Bapengda Provinsi Jawa Timur',
    version: '5.0-hybrid',
    exportedAt: now.toISOString(),
    exportedBy: String(payload.exportedBy || 'Admin Pusat'),
    collections: {
      Users: Array.isArray(cols.Users) ? cols.Users : [],
      Cars: Array.isArray(cols.Cars) ? cols.Cars : [],
      Guests: Array.isArray(cols.Guests) ? cols.Guests : [],
      Reservations: Array.isArray(cols.Reservations) ? cols.Reservations : [],
      Taxes: Array.isArray(cols.Taxes) ? cols.Taxes : [],
      Fuels: Array.isArray(cols.Fuels) ? cols.Fuels : [],
      Services: Array.isArray(cols.Services) ? cols.Services : [],
      Settings: (cols.Settings && typeof cols.Settings === 'object') ? cols.Settings : {}
    }
  };

  const jsonContent = JSON.stringify(backupDoc, null, 2);
  const blob = Utilities.newBlob(jsonContent, 'application/json', fileName);
  const file = backupFolder.createFile(blob);
  setFileViewPermissionSafe_(file);

  // Rapikan backup lama jika melebihi batas MAX_DRIVE_JSON_BACKUPS
  if (CONFIG.MAX_DRIVE_JSON_BACKUPS > 0) {
    try {
      const allBackups = [];
      const iter = backupFolder.getFiles();
      while (iter.hasNext()) {
        const f = iter.next();
        if (!f.isTrashed() && /\.json$/i.test(f.getName())) {
          allBackups.push(f);
        }
      }
      if (allBackups.length > CONFIG.MAX_DRIVE_JSON_BACKUPS) {
        allBackups.sort(function (a, b) {
          return b.getDateCreated().getTime() - a.getDateCreated().getTime();
        });
        for (let i = CONFIG.MAX_DRIVE_JSON_BACKUPS; i < allBackups.length; i++) {
          allBackups[i].setTrashed(true);
        }
      }
    } catch (e) {}
  }

  try {
    const ss = getOrCreateSpreadsheet_();
    appendSyncLog_(ss, 'backupToDrive', 'Backup JSON disimpan ke Drive: ' + fileName);
  } catch (e) {}

  return {
    ok: true,
    fileId: file.getId(),
    fileName: file.getName(),
    url: file.getUrl(),
    sizeBytes: file.getSize(),
    createdAt: now.toISOString(),
    folderUrl: backupFolder.getUrl(),
    driveFolderUrl: rootFolder.getUrl(),
    message: 'Cadangan database JSON berhasil disimpan ke Google Drive (' + fileName + ').'
  };
}

function handleListDriveBackups_() {
  const rootFolder = getOrCreateRootDriveFolder_();
  const backupFolder = getOrCreateSubFolder_(rootFolder, 'Backup_Database_JSON');
  const iter = backupFolder.getFiles();
  const backups = [];

  while (iter.hasNext()) {
    const f = iter.next();
    if (!f.isTrashed() && /\.json$/i.test(f.getName())) {
      backups.push({
        id: f.getId(),
        name: f.getName(),
        url: f.getUrl(),
        sizeBytes: f.getSize(),
        createdAt: f.getDateCreated().toISOString()
      });
    }
  }

  backups.sort(function (a, b) {
    return String(b.createdAt).localeCompare(String(a.createdAt));
  });

  return {
    ok: true,
    backups: backups,
    folderUrl: backupFolder.getUrl(),
    driveFolderUrl: rootFolder.getUrl()
  };
}

function handleRestoreFromDrive_(payload) {
  const fileId = String(payload.fileId || '').trim();
  if (!fileId) {
    return { ok: false, message: 'ID file backup Google Drive tidak valid.' };
  }

  const file = DriveApp.getFileById(fileId);
  const raw = file.getBlob().getDataAsString('UTF-8');
  const parsed = JSON.parse(raw);
  const cols = parsed.collections || parsed;

  if (!cols || typeof cols !== 'object' || !Array.isArray(cols.Users)) {
    return { ok: false, message: 'Format file backup JSON di Google Drive tidak valid.' };
  }

  return {
    ok: true,
    fileName: file.getName(),
    exportedAt: parsed.exportedAt || file.getDateCreated().toISOString(),
    collections: cols,
    message: 'File backup ' + file.getName() + ' berhasil dibaca dari Google Drive.'
  };
}
