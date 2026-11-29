// IndexedDB API is kind of a pain to wokrk with. Makes sense to use a dependency of some sort.
// However, the idb npm package is very difficult to debug, and I can't really understand what it's doing.
// This would be fine if it worked, but I'm running into a bug where when I save something, it saves multiple times.
// It is very difficult to tell if the bug is something I'm doing, or something they're doing.
// So we're just writing our own simple wrapper around it, rather than rely on their proxified promisified mess.
//
// NOTE: it is no longer a thing wrapper over IDB. Rather, it is highly opinionated as to how you should and shouldn't use it.
// The aim is to simplify the usage code as much as possible. There are simply too many decisions we can make as to 
// how the database is being used, and most of the decisions don't matter - I think it would be better
// if I just had a package that just made what I have learned to be the best decisions just once.
//
// NOTE: We sacrifice optimal performance or usage patterns in favour of simplicity in some cases:
//      - transactions are specified to always span all tables, for instance. this simplifies upstream code significantly. 
//        we'll have to rewrite it to something else if this doesn't work.
//        This API would be better if indexeddb could simply figure out which tables were part of the tranasction
//        when it is initiated.
//
// NOTE: indexeddb transactions rely on you responding to an action directly in the event tick in which a callback was returned
// a bit like preventDefault(), so you cannot interlace other non-IDB async stuff between them - the transaction is gone by the time 
// it re-enters into your code. TODO: validate. I think its 1 event tick delay or something. There needs to be time for the round trip after all.

import { filterInPlace } from "./array-utils";
import { assert } from "./assert";
import { Loading, Result, GetResult, fromPromise, then, loading, setLoadingValue, join, fromPromise, withDefault, loaded } from "./async-utils";

export function bytesToMegabytes(bytes: number) {
    return bytes / 1024 / 1024;
}

// NOTE: You'll need to use this to monitor your indexed database usage.
// For some use-cases on some browsers (chrome and not firefox, surprisingly), 
// it will grow infinitely, and you won't realize till your storage takes up 15GB for the tab,
// at which point the tab can no longer open, so you can't debug it even if you wanted to.
function getEstimatedDataUsage() {
    const result = fromPromise(navigator.storage.estimate());
    const resultOrDefault = withDefault(result, {});
    return then(val => {
        if (!val.usage) return;
        return bytesToMegabytes(val.usage);
    }, resultOrDefault);
}

export type SingleTableDefiniton<T> = {
    name:    TableName<T>;
    keyPath: keyof T & string;
    keyGen:  KeyGenerator;
};

function log(...messages: any[]) {
    console.log("[idb]", ...messages);
}

function logError(...messages: any[]) {
    console.error("[idb]", ...messages);
}

// You would typically just put a bunch of schemas into a table, and use that to refer to the various stores.
export type AllTables = Record<string, AnyTableDef>;
export type AnyTableDef = SingleTableDefiniton<any> | MetadataPairTableDef<any, any>;

// A way to define pairs of tables - one to hold large json blobs and such being the 'data' table, and 
// another one to hold smaller information being the 'metadata't able.
// A very common pattern, but kinda annoying to set up each time. 
export type MetadataPairTableDef<TData, TMetadata> = {
    data:           SingleTableDefiniton<TData>; 
    metadata:       SingleTableDefiniton<TMetadata>

    toMetadata: (data: TData) => TMetadata;

    // I used to enqueue all the metadata loads and run them sequentially for some reason.
    // TODO: remove once we've confirmed we dont need to do this
    // loadedMetadata: number;
    // queue:          Loading<TMetadata[]>[] | undefined;
    allItemsAsync: TMetadata[];
};

export const KEYGEN_NONE = 0;
export const KEYGEN_AUTOINCREMENT = 1;

export type KeyGenerator
    = typeof KEYGEN_NONE
    | typeof KEYGEN_AUTOINCREMENT;

export type TableName<_T> = string & { __TableName: void; };

export function newTableDef<T>(
    name: string,
    keyPath: keyof T & string,
    keyGen: KeyGenerator = KEYGEN_NONE
): SingleTableDefiniton<T> {
    return {
        name: name as TableName<T>,
        keyPath: keyPath,
        keyGen
    };
}

function isMetadataPair(value: AnyTableDef): value is MetadataPairTableDef<any, any> {
    return "data" in value && "metadata" in value;
}

export function openConnection(
    name: string, 
    version: number,  // Dont forget to bump whenever you add tables.
    tables: AllTables, 
    methods: {
        // When other tabs have this open: https://developer.mozilla.org/en-US/docs/Web/API/IDBOpenDBRequest/blocked_event
        onBlocked: (ev: IDBVersionChangeEvent) => void,
        // https://developer.mozilla.org/en-US/docs/Web/API/IDBDatabase/close_event
        onUnexpectedlyClosed: (ev: Event) => void,
    },
) {
    const result = loading<Result<IDBDatabase>>();

    const openRequest = window.indexedDB.open(name, version);

    const mb = getEstimatedDataUsage();
    then(mb => {
        if (mb !== undefined) {
            if (mb > 5 * 1024) {
                logError("Your program is using over 5GB of storage. It won't be openable anymore if it starts using over 15 gb.");
            } else if (mb > 1024) {
                logError("Your program is using over 1GB of storage. There may be a bug somewhere");
            }
        } else {
            log("couldn't estimate storage usage...");
        }
    }, mb);

    openRequest.onupgradeneeded = () => {
        log("Upgrading IndexedDB", name, version)

        const idb = openRequest.result;

        const processedTableNames = new Set<string>();

        function processTableDef(table: SingleTableDefiniton<any>) {
            if (processedTableNames.has(table.name)) {
                throw new Error("You repeated the same table name twice");
            }
            processedTableNames.add(table.name);

            let autoIncrement = undefined;
            if (table.keyGen === KEYGEN_AUTOINCREMENT) {
                autoIncrement = true;
            } else if (table.keyGen === KEYGEN_NONE) {
                autoIncrement = false;
            }

            try {
                idb.createObjectStore(table.name, {
                    keyPath: table.keyPath,
                    autoIncrement: autoIncrement,
                });
                log("Created object store", table);
            } catch (error) {
                if (error instanceof DOMException && error.name === "ConstraintError") {
                    // this error just means the table already exists - it can be ignored
                    log("Created object store", table);
                } else {
                    throw error;
                }
            }

        }

        // Don't delete object stores. 
        // This is because we don't want to delete user data in an automated fashion, on this side of the API boundary, ever.
        for (const key in tables) {
            const value = tables[key];

            if (isMetadataPair(value)) {
                processTableDef(value.data);
                processTableDef(value.metadata);
            } else {
                processTableDef(value);
            }
        }
    };
    openRequest.onsuccess = () => {
        const idb = openRequest.result;
        openRequest.result.onclose = (ev) => {
            methods.onUnexpectedlyClosed(ev);
        }
        setLoadingValue(result, { value: idb });
    };
    openRequest.onerror = (err) => {
        setLoadingValue(result, { error: "" + err });
    };
    openRequest.onblocked = (event) => {
        methods.onBlocked(event);
    };

    return result;
}

export type TransactionData = { raw: IDBTransaction; };
// TODO: ReadTransaction<T>, T extends TableDefiniton<any>[];
export type ReadTransaction  = TransactionData & { __ReadTransaction: void; };
export type WriteTransaction = ReadTransaction & { __WriteTransaction: void; };

function processTables(tables: AnyTableDef[], fn: (table: SingleTableDefiniton<any>) => void) {
    for (const table of tables) {
        if (isMetadataPair(table)) {
            fn(table.metadata);
            fn(table.data);
        } else {
            fn(table);
        }
    }
}

/** Specify the tables you actually want to read/write */
export function newReadTransaction(idb: IDBDatabase, tables: AnyTableDef[]): ReadTransaction {
    const tableNames: string[] = [];
    processTables(tables, t => tableNames.push(t.name));

    const transaction = idb.transaction(tableNames, "readonly");
    transaction.onerror = function(err) {
        log('[read-tx] - ERROR', err);
    };
    transaction.oncomplete = function() {
        log('[read-tx] - DONE');
    };

    const tx: TransactionData = { raw: transaction, };
    return tx as ReadTransaction;
}

/** Specify the tables you actually want to read/write */
export function newWriteTransaction(idb: IDBDatabase, tables: AnyTableDef[]): WriteTransaction {
    const tableNames: string[] = [];
    processTables(tables, t => tableNames.push(t.name));

    const transaction = idb.transaction(tableNames, "readwrite", { durability: "strict" });
    transaction.onerror = function(err) {
        log('[write-tx] - ERROR', err);
    };
    transaction.oncomplete = function() {
        log('[write-tx] - DONE');
    };

    const tx: TransactionData = { raw: transaction };
    return tx as WriteTransaction;
}

export function abortTransaction(tx: ReadTransaction | WriteTransaction) {
    tx.raw.abort();
}

export type ValidKey = string | number;

export function keyIsNil(key: ValidKey): boolean {
    if (typeof key === "number") return key <= 0;
    if (typeof key === "string") return key.length === 0;
    throw new Error("Invalid key: " + key);
}

function loadingFromIdbRequest<T>(req: IDBRequest<T>, errorMessage = "IDB error"): Loading<Result<T>> {
    const loading = loading<Result<T>>();
    req.onsuccess = () => setLoadingValue(loading, { value: req.result });
    req.onerror = (err) => {
        logError(err);
        setLoadingValue(loading, { error: errorMessage + ": " + err });
    }
    return loading;
}

export function getOne<T>(tx: ReadTransaction, table: SingleTableDefiniton<T>, key: ValidKey) {
    const store = tx.raw.objectStore(table.name);
    const txGetRequest = store.get(key);
    return loadingFromIdbRequest<T>(txGetRequest);
}

export function getAll<T>(tx: ReadTransaction, table: SingleTableDefiniton<T>) {
    const store = tx.raw.objectStore(table.name);
    const txGetRequest: IDBRequest<T[]> = store.getAll();
    return loadingFromIdbRequest(txGetRequest);
}

// TODO: use cursors for pagination and range scans

/**
 * You can use this to either create something, if you're generating IDs yourself,
 * or to edit an existing thing. When you don't know the id of your thing, use {@link createOne} instead;
 */
export function putOne<T>(tx: WriteTransaction, table: SingleTableDefiniton<T>, value: T) {
    const store = tx.raw.objectStore(table.name);
    const txGetRequest: IDBRequest = store.put({ ...value });
    return loadingFromIdbRequest(txGetRequest);
}

type WriteRequest<T> = {
    table: SingleTableDefiniton<T>; 
    value: T;
};

// Generics.
export function writeRequest<T>(
    table: SingleTableDefiniton<T>,
    value: T,
) {
    return { table, value };
}

/** See {@link putOne} */
export function putMany(tx: WriteTransaction, writes: WriteRequest<any>[]) {
    const puts = writes.map(w => putOne(tx, w.table, w.value));
    return join(puts);
}

/**
 * Deletes the value from the table, and resets it's id to the zero value.
 */
export function deleteOne(tx: WriteTransaction, table: SingleTableDefiniton<any>, id: ValidKey) {
    const store = tx.raw.objectStore(table.name);
    const txGetRequest: IDBRequest = store.delete(IDBKeyRange.only(id));
    return loadingFromIdbRequest(txGetRequest);
}

type DeleteRequest = { table: SingleTableDefiniton<any>, id: ValidKey };
export function deleteMany(tx: WriteTransaction, deletions: DeleteRequest[]) {
    const deletes = deletions.map(req => deleteOne(tx, req.table, req.id))
    return join(deletes);
}

/**
 * Creates a _new_ value in the table (regardless of if the id is present or not),
 * and then assigns this new id to value[table.keyPath].
 */
export function createOne<T>(tx: WriteTransaction, table: SingleTableDefiniton<T>, value: T) {
    const store = tx.raw.objectStore(table.name);

    const payload: T = { ...value };
    delete payload[table.keyPath];

    const txGetRequest: IDBRequest = store.add(payload);
    const completed = loadingFromIdbRequest(txGetRequest);
    return then(completed => {
        if ("error" in completed) return completed;

        // TODO: check if completed.value === txGetRequest.result
        const generatedId = txGetRequest.result;
        value[table.keyPath] = generatedId;

        return completed;
    }, completed);
}

/**
 * If each row of your database contains lots of data, like JSON blobs, then it can be more efficient
 * to have a 'metadata' table and a 'data' table. Since it is a bit annoying to do this each time,
 * I've added a couple helpers for this - I don't want to end up in a situation where it may be better
 * to do two tables, but for short-term convenience sake, I just do one table.
 * It is actually very simple, but it is easy to fall into thinking otherwise.
 */
export function newMetadataPairTableDef<TData, TMetadata>(
    baseName: string,
    getMetadata: (data: TData) => TMetadata,
    key: keyof TData & string,
    metadataKey: keyof TMetadata & string,
): MetadataPairTableDef<TData, TMetadata> {
    const dataTable     = newTableDef<TData>(baseName + "_data", key, KEYGEN_NONE);
    const metadataTable = newTableDef<TMetadata>(baseName + "_metadata", metadataKey, KEYGEN_AUTOINCREMENT);

    return {
        data:           dataTable,
        metadata:       metadataTable,
        toMetadata:     getMetadata,
        allItemsAsync:  [],
    };
}

// No getAllData function, to discourage such thing
export function getAllMetadata<TData, TMetadata>(tx: ReadTransaction, tables: MetadataPairTableDef<TData, TMetadata>) {
    if (tables.allItemsAsync) {
        return loaded(tables.allItemsAsync);
    }

    const valOrError = getAll(tx, tables.metadata);
    const val = withDefault(valOrError, []);
    return then(val => {
        tables.allItemsAsync = val;
        return val;
    }, val)
}

export function getData<TData, TMetadata>(
    tx: ReadTransaction,
    tables: MetadataPairTableDef<TData, TMetadata>,
    id: ValidKey
): Loading<Result<{ data: TData; metadata: TMetadata }>> {
    const metadata = getAllMetadata(tx, tables);
    const data     = getOne(tx, tables.data, id)
    return then((data, metadata) => {
        if ("error" in data) return { error: data.error };

        const mIdx = metadata.findIndex(meta => {
            return (meta[tables.metadata.keyPath] as ValidKey) === data.value[tables.data.keyPath]
        })
        assert(mIdx !== -1)

        return { 
            value: { data: data.value, metadata: metadata[mIdx] } 
        };
    }, data, metadata)
}

/**
 * Updates one _Existing_ data/metadata pair
 */
export function updateData<TData, TMetadata>(
    tx:      WriteTransaction,
    tables:  MetadataPairTableDef<TData, TMetadata>,
    newData: TData,
) {
    const id     = newData[tables.data.keyPath] as ValidKey;
    const target = tables.allItemsAsync.find(m => m[tables.metadata.keyPath] === id);

    if (!target) {
        const message = "Metadata was not present in loaded metadata list. Only metadata we have first loaded can be updated.";
        logError(message);
        return loaded({ error: message });
    }

    const newMetadata = tables.toMetadata(newData);

    // Update metadata optimistically (data* guy will not like this one bit, iykyk)
    assignToObject(target, newMetadata);
    const existingData = getOne(tx, tables.data, id);
    const existingMetadata = getOne(tx, tables.metadata, id);

    return then((existingData, existingMetadata) => {
            if (!("value" in existingData && "value" in existingMetadata)) {
                const message = "Metadata or data with this ID doesn't already exist";
                logError(message);
                return { error: message };
            }

            const putData = putOne(tx, tables.data, newData);
            const putMeta = putOne(tx, tables.metadata, newMetadata);

            return then((_, __) => {
                return { data: newData, metadata: newMetadata };
            }, putData, putMeta)
    }, existingData, existingMetadata)
}

/**
 * saveData   -> Create or save data, don't care what ID it gets
 * updateData -> Update existing data we already created, ID is irrelevant
 * createData -> Create new data, want a new ID and don't care what it is
 * putData    -> Create or save data, to this very specific ID.
 */

/**
 * If the id is nil, creates a new data/metadata pair.
 * Else, updates the existing data/metadata pair.
 */
export function saveData<TData, TMetadata>(
    tx:      WriteTransaction,
    tables:  MetadataPairTableDef<TData, TMetadata>,
    newData: TData,
    cb: Then<Result<{ data: TData, metadata: TMetadata }>>,
): Done {
    const id  = newData[tables.data.keyPath] as ValidKey;

    if (keyIsNil(id)) {
        return createData(tx, tables, newData, cb);
    }

    return updateData(tx, tables, newData, cb);
}

export function createData<TData, TMetadata>(
    tx: WriteTransaction,
    tables: MetadataPairTableDef<TData, TMetadata>,
    newData: TData,
    cb: Then<Result<{ data: TData, metadata: TMetadata }>>,
): Done {
    const metadata = tables.toMetadata(newData);

    return createOne(tx, tables.metadata, metadata, (idResult) => {
        if ("error" in idResult) {
            return cb({ error: idResult.error });
        }

        // Link the data the user passed in to the metadata by mutating it directly
        // @ts-expect-error I hardley knower
        newData[tables.data.keyPath] = idResult.value;

        putOne(tx, tables.data, newData, () => {
            // Since we know what happens to the list when we create an item in the database, we can 
            // simply do the same on our side as well, rather than reloading all entries from the database.
            const idx = tables
                .allItemsAsync
                .findIndex(val => val[tables.metadata.keyPath] === metadata[tables.metadata.keyPath]);

            if (idx !== -1) {
                return cb({ error: "Something else already created this data while we were creating it !!!"});
            }

            tables.allItemsAsync.push(metadata);
            return cb({ value: { data: newData, metadata: metadata } });
        });

        return DONE;
    })
}

export function putData<TData, TMetadata>(
    tx: WriteTransaction,
    tables: MetadataPairTableDef<TData, TMetadata>,
    newData: TData,
    cb: Then<boolean>,
    id: ValidKey,
): Done {
    assert(typeof newData[tables.data.keyPath] === typeof id);

    // @ts-expect-error it is not smart enough to notice the assert above
    newData[tables.data.keyPath] = id;
    const newMetadata = tables.toMetadata(newData);

    putOne(tx, tables.metadata, newMetadata, () => {
        const idx = tables.allItemsAsync.findIndex(m => m[tables.metadata.keyPath] === id);
        if (idx === -1) {
            tables.allItemsAsync.push(newMetadata);
        } else {
            assignToObject(tables.allItemsAsync[idx], newMetadata);
        }

        return onWritten();
    });

    putOne(tx, tables.data, newData, onWritten);

    let count = 0;
    function onWritten(): Done {
        count++;
        if (count === 2) return cb(true);
        return DONE_ALREADY;
    }

    return DONE_ALREADY;
}

// Allows object references to be stable
function assignToObject<T>(dst: T, src: T) {
    for (const k in src) {
        dst[k] = src[k];
    }
}

export function deleteData<TData, TMetadata>(
    tx:     WriteTransaction,
    tables: MetadataPairTableDef<TData, TMetadata>,
    id:     ValidKey,
    cb:     Then<void>
): Done {
    deleteOne(tx, tables.metadata, id,  () => {
        filterInPlace(tables.allItemsAsync, m => m[tables.metadata.keyPath] !== id);
        return onDeleted();
    });

    deleteOne(tx, tables.data, id,  onDeleted);

    let completed = 0;
    function onDeleted(): Done {
        completed++;
        if (completed === 2) return cb();
        return DONE_ALREADY;
    }

    return DONE_ALREADY;
}


