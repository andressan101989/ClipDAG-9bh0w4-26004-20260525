import type {
  ReelDraftUploadRecord,
  ReelDraftUploadStorage,
} from './reelDraftUploadSession';
import { sanitizeReelDraftUploadSession } from './reelDraftUploadSession';
import { isCanonicalCloudflareTusUploadUrl } from './cloudflareTusUrl';

const DATABASE_NAME='nelyon-reel-draft-upload-v1';
const DATABASE_VERSION=2;
const SESSION_STORE='sessions';
const BLOB_STORE='source-blobs';
const TUS_STORE='tus-urls';

function requestResult<T>(request:IDBRequest<T>):Promise<T> {
  return new Promise((resolve,reject)=>{
    request.onsuccess=()=>resolve(request.result);
    request.onerror=()=>reject(request.error??new Error('reel_draft_storage_failed'));
  });
}

function transactionDone(transaction:IDBTransaction):Promise<void> {
  return new Promise((resolve,reject)=>{
    transaction.oncomplete=()=>resolve();
    transaction.onabort=()=>reject(transaction.error??new Error('reel_draft_storage_aborted'));
    transaction.onerror=()=>reject(transaction.error??new Error('reel_draft_storage_failed'));
  });
}

function openDatabase():Promise<IDBDatabase> {
  return new Promise((resolve,reject)=>{
    const request=indexedDB.open(DATABASE_NAME,DATABASE_VERSION);
    request.onupgradeneeded=(event)=>{
      const database=request.result;
      if(!database.objectStoreNames.contains(SESSION_STORE)) database.createObjectStore(SESSION_STORE);
      const blobStore=database.objectStoreNames.contains(BLOB_STORE)
        ?request.transaction!.objectStore(BLOB_STORE)
        :database.createObjectStore(BLOB_STORE);
      if(!database.objectStoreNames.contains(TUS_STORE)) database.createObjectStore(TUS_STORE);
      if((event.oldVersion??0)<2&&database.objectStoreNames.contains(SESSION_STORE)) {
        const sessionStore=request.transaction!.objectStore(SESSION_STORE);
        const cursorRequest=sessionStore.openCursor();
        cursorRequest.onsuccess=()=>{
          const cursor=cursorRequest.result;
          if(!cursor) return;
          const legacy=cursor.value as Partial<ReelDraftUploadRecord>|undefined;
          if(legacy?.session&&legacy.blob instanceof Blob) {
            blobStore.put(legacy.blob,cursor.key);
            cursor.update(legacy.session);
          }
          cursor.continue();
        };
      }
    };
    request.onsuccess=()=>resolve(request.result);
    request.onerror=()=>reject(request.error??new Error('reel_draft_storage_open_failed'));
    request.onblocked=()=>reject(new Error('reel_draft_storage_blocked'));
  });
}

const recordKey=(ownerId:string,sessionId:string)=>`${ownerId}:${sessionId}`;

export function createReelDraftUploadSessionStorage():ReelDraftUploadStorage {
  return {
    async getSession(ownerId,sessionId) {
      const database=await openDatabase();
      try {
        const transaction=database.transaction(SESSION_STORE,'readonly');
        const value=await requestResult(transaction.objectStore(SESSION_STORE).get(recordKey(ownerId,sessionId)));
        await transactionDone(transaction);
        return value&&typeof value==='object'?sanitizeReelDraftUploadSession(value):null;
      } finally { database.close(); }
    },
    async get(ownerId,sessionId) {
      const database=await openDatabase();
      try {
        const transaction=database.transaction([SESSION_STORE,BLOB_STORE],'readonly');
        const key=recordKey(ownerId,sessionId);
        const [value,blob]=await Promise.all([
          requestResult(transaction.objectStore(SESSION_STORE).get(key)),
          requestResult(transaction.objectStore(BLOB_STORE).get(key)),
        ]);
        await transactionDone(transaction);
        if(!value||typeof value!=='object'||!(blob instanceof Blob)) return null;
        return {session:sanitizeReelDraftUploadSession(value),blob};
      } finally { database.close(); }
    },
    async put(record) {
      if(!(record.blob instanceof Blob)) throw new Error('reel_draft_blob_missing');
      const session=sanitizeReelDraftUploadSession(record.session);
      const database=await openDatabase();
      try {
        const transaction=database.transaction([SESSION_STORE,BLOB_STORE],'readwrite');
        const key=recordKey(session.ownerId,session.sessionId);
        transaction.objectStore(SESSION_STORE).put(session,key);
        transaction.objectStore(BLOB_STORE).put(record.blob,key);
        await transactionDone(transaction);
      } finally { database.close(); }
    },
    async updateSession(nextSession) {
      const session=sanitizeReelDraftUploadSession(nextSession);
      const database=await openDatabase();
      try {
        const transaction=database.transaction(SESSION_STORE,'readwrite');
        const store=transaction.objectStore(SESSION_STORE);
        const key=recordKey(session.ownerId,session.sessionId);
        const existing=await requestResult(store.get(key));
        if(!existing) {
          transaction.abort();
          throw new Error('reel_draft_session_not_found');
        }
        store.put(session,key);
        await transactionDone(transaction);
      } finally { database.close(); }
    },
    async purgeSource(ownerId,sessionId) {
      const database=await openDatabase();
      try {
        const transaction=database.transaction(BLOB_STORE,'readwrite');
        transaction.objectStore(BLOB_STORE).delete(recordKey(ownerId,sessionId));
        await transactionDone(transaction);
      } finally { database.close(); }
    },
    async purgeOwner(ownerId) {
      const database=await openDatabase();
      try {
        const transaction=database.transaction([SESSION_STORE,BLOB_STORE,TUS_STORE],'readwrite');
        const prefix=`${ownerId}:`;
        await Promise.all([
          deleteKeysWithPrefix(transaction.objectStore(SESSION_STORE),prefix),
          deleteKeysWithPrefix(transaction.objectStore(BLOB_STORE),prefix),
          deleteKeysWithPrefix(transaction.objectStore(TUS_STORE),prefix),
        ]);
        await transactionDone(transaction);
      } finally { database.close(); }
    },
    async remove(ownerId,sessionId) {
      const database=await openDatabase();
      try {
        const transaction=database.transaction([SESSION_STORE,BLOB_STORE],'readwrite');
        const key=recordKey(ownerId,sessionId);
        transaction.objectStore(SESSION_STORE).delete(key);
        transaction.objectStore(BLOB_STORE).delete(key);
        await transactionDone(transaction);
      } finally { database.close(); }
    },
  };
}

interface TusUploadRecord {
  size:number|null;
  metadata:Record<string,string>;
  creationTime:string;
  uploadUrl:string|null;
  parallelUploadUrls:string[]|null;
}

interface RestorableTusUploadRecord extends TusUploadRecord {
  urlStorageKey:string;
}

const SHA256_PATTERN=/^[0-9a-f]{64}$/;

function restorableTusRecord(key:string,value:unknown):RestorableTusUploadRecord|null {
  if(!value||typeof value!=='object') return null;
  const record=value as TusUploadRecord;
  if(typeof record.creationTime!=='string'||!record.metadata||typeof record.metadata!=='object'
    ||!isCanonicalCloudflareTusUploadUrl(record.uploadUrl)
    ||record.parallelUploadUrls!==null) return null;
  return {...record,urlStorageKey:key};
}

function findTusRecords(store:IDBObjectStore,prefix:string):Promise<RestorableTusUploadRecord[]> {
  return new Promise((resolve,reject)=>{
    const records:RestorableTusUploadRecord[]=[];
    const request=store.openCursor();
    request.onsuccess=()=>{
      const cursor=request.result;
      if(!cursor) { resolve(records); return; }
      const key=String(cursor.key);
      if(key.startsWith(prefix)) {
        const record=restorableTusRecord(key,cursor.value);
        if(record) records.push(record);
      }
      cursor.continue();
    };
    request.onerror=()=>reject(request.error??new Error('reel_draft_storage_failed'));
  });
}

function deleteKeysWithPrefix(store:IDBObjectStore,prefix:string):Promise<void> {
  return new Promise((resolve,reject)=>{
    const request=store.openCursor();
    request.onsuccess=()=>{
      const cursor=request.result;
      if(!cursor) { resolve(); return; }
      if(String(cursor.key).startsWith(prefix)) cursor.delete();
      cursor.continue();
    };
    request.onerror=()=>reject(request.error??new Error('reel_draft_storage_failed'));
  });
}

export function createReelDraftTusUrlStorage(ownerId:string,sessionId:string) {
  const prefix=`${ownerId}:${sessionId}:`;
  return {
    async findAllUploads():Promise<RestorableTusUploadRecord[]> {
      const database=await openDatabase();
      try {
        const transaction=database.transaction(TUS_STORE,'readonly');
        const records=await findTusRecords(transaction.objectStore(TUS_STORE),prefix);
        await transactionDone(transaction);
        return records;
      } finally { database.close(); }
    },
    async findUploadsByFingerprint(fingerprint:string):Promise<RestorableTusUploadRecord[]> {
      if(!SHA256_PATTERN.test(fingerprint)) return [];
      const database=await openDatabase();
      try {
        const transaction=database.transaction(TUS_STORE,'readonly');
        const key=`${prefix}${fingerprint}`;
        const value=await requestResult(transaction.objectStore(TUS_STORE).get(key));
        await transactionDone(transaction);
        const record=restorableTusRecord(key,value);
        return record?[record]:[];
      } finally { database.close(); }
    },
    async addUpload(fingerprint:string,upload:TusUploadRecord):Promise<string> {
      if(!SHA256_PATTERN.test(fingerprint)) throw new Error('invalid_reel_draft_fingerprint');
      const key=`${prefix}${fingerprint}`;
      const database=await openDatabase();
      try {
        const transaction=database.transaction(TUS_STORE,'readwrite');
        transaction.objectStore(TUS_STORE).put(upload,key);
        await transactionDone(transaction);
        return key;
      } finally { database.close(); }
    },
    async removeUpload(urlStorageKey:string):Promise<void> {
      if(!urlStorageKey.startsWith(prefix)) return;
      const database=await openDatabase();
      try {
        const transaction=database.transaction(TUS_STORE,'readwrite');
        transaction.objectStore(TUS_STORE).delete(urlStorageKey);
        await transactionDone(transaction);
      } finally { database.close(); }
    },
  };
}
