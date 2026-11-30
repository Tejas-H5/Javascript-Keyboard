Going to start making these dev logs. 
They were useful for me to write in another project.

# 2026-11-29 - async await - is it needed?

I've spent a large part of this project avoiding `async`/`await`.
It would be simpler for me to just convert a bunch of my stuff over to async await, 
    but I'm also curious if it's even possible to write good code without async/await.

The main problems I find with async await are:
- It is sequential by default
- Typescript treats code inside async-await as if it all ran within
    a single syncronous function. This is probably a tradeoff for convenience,
    but it does mean that some concurrency bugs that it would otherwise have
    caught with a callback approach would not be caught with async-await.
    A value being `T | null` for example - if it's a field of an object, 
    correct async-await code would re-check it after every continuation but
    typescript relaxes this check when you're using `async-await` instead of callbacks.
- It leaks into the rest of my code, and I prefer not having async methods where possible
    - But any alternative will also leak into the rest of my code :D
- Callbacks are closer to what is actually going on

What I have right now is basically callbacks + a bunch of conventions around how to 
    use callbacks in such a way that they are easier to work with.
The main downsides of a callbacks-based approach are:

- Continuations must be invoked manually. 
    It's pretty easy to get bugs where you forgot to call a callback.
- Concurrency becomes more verbose. You now need to explicitly check if all your things have completed and _then_
    invoke the rest of the continuation
- Sequential code becomes more verbose, and it's a lot harder to do branching and
    for-loops.

These are 3 massive downsides against 4 essentially nitpicks against async-await.
This is why no-one does callback based programming.

Anyway, here are my utils I have for writing callback-based async code:

```ts
// Don't forget to continue your continuations
export type Done = number & { readonly __ThenResult: unique symbol };
export type Then<T> = (value: T) => Done;
// Callbacks should return this to explicitly indicate that no further continuations need to be called.
export const DONE = undefined as unknown as Done;
// Use These in places where it looks like we should have called a continuation, but we didn't on purpose:
export const CANCELLED = DONE;
export const DONE_ELSEWHERE = DONE;
export const DEPS_NOT_DONE_YET = DONE;
// RUST mentioned?!?
export type Result<T, E=string> = | { value: T; } | { error: E  };
```

That is actually everything.
Most of these are type helpers. 
Instead of a method returning a promise, it returns `DONE` indicating that it does async work.
If I've forgotten to return DONE from a `Then<T>`, typescript will tell me.
This makes it a lot harder to forget continuations but not impossible still.
Concurrency looks something like this:

```ts
function initGlobalContext(cb: Then<void>): Done {
    cb = trackTask("Initializing state", cb);

    let dspInitialized = false;
    initDspLoopInterface(..., () => {
        dspInitialized = true;
        return onSubsystemsInitialized();
    });

    let repo: DataRepository | undefined;
    newDataRepository(repoLoaded => { 
        repo = repoLoaded;
        return onSubsystemsInitialized();
    });

    return DONE_ELSEWHERE;

    function onSubsystemsInitialized(): Done {
        if (!dspInitialized || !repo) return CANT_CONTINUE_YET;
        ...
    }
}
```

The `return DONE_ELSEWHERE;` tells me that we don't call `cb()` here, because we call it elsewhere.

The `onSubsystemsInitialized` is actually defined _after_ the `return` statement. 
This allows us to fully understand the first part of `initGlobalContext` in it's
    entirety before we need to read subsequent code, which makes it read linearly like async-await code.

The `return  CANT_CONTINUE_YET;` tells me that we don't call `cb()` here because 
    our dependencies haven't been populated yet.

This approach can be used to do basically any kind of control flow with callbacks. 
We need callbacks to do if-like behaviour:

```ts
function thing(cb: Then, val: boolean): Done {
    if (val) {
        return otherThing(() => cb())
    }

    return cb();
}
```

For-loops can also be done, but they are a bit complicated:

```ts
function thing(cb: Then, items: Values[]): Done {
    let done = 0;
    for (const value) {
        doParallelThing(value, () => {
            done += 1;
            if (done !== items.length) {
                return DEPS_NOT_DONE_YET;
            }
            return onProcessed();
        });
    }
    return DONE_ELSEWHERE;
}
```

As opposed to the async await approach:

```ts
function thing(items: Values[]) {
    for (const item of items) {
        await doParallelThing(item);
    }
}
```

See how simple the async await is? 
Except wait a second we've turned what was a concurrent operation into a sequential one.
Gee You're absolutely right let me do that one again:

```ts
function thing(items: Values[]) {
    return Promise.all(items.map(() => doParallelThing(item)))
}
```

Woah that was even less code.
Am I doing something wrong? Hmm..
I am by no means telling people that they should use callback-based async code, 
    nor that I have figured out the 'correct' way to do things, yet.

Just for fun, here's what the sequential version looks like with callbacks:


For-loops can also be done, but they are a bit complicated:

```ts
function thing(cb: Then, items: Values[]): Done {
    const iterator = (i: number) => {
        if (i === items.length) return cb();
        const item = items[i];
        return doParallelThing(item, () => iterator(i + 1);
    }
    return iterator(0);
}
```

Yep its a linear recursion. xDD.

Anyway async await is looking pretty good after this one.

## Fixing our callback based approach

Can our callback based approach be fixed? Or is it inherently doomed to be ass forever?
Our approach needs to:

- Be simple
- Be concurrent by default
- Make it impossible to forget continuations
- Make control flow in async code simple

I've thought of a bunch of stuff but the most promising idea is something kinda like 
    promises but not quite promises:

```ts
function initGlobalContext(): Loading<GlobalContext> {
    // cb = trackTask("Initializing state", cb); TODO: figure out hwo to do this
    const dsp  = initDspLoopInterface(onDspMessage);
    const repo = initDataRepository();

    return then(dsp, repo, (dsp, repo) => {
        const sequencer = newSequencer();
        const ctx = newGlobalContext(sequencer, repo);

        let cleanDb = loading()
        if (debugFlags.cleanDb) {
            cleanDb = cleanDb();
        }

        return then(cleanDb, () => {
            if (debugFlags.testSoundLab) {
                setViewSoundLab(ctx);

                if (debugFlags.testSoundLabLoadPreset) {
                    return loadAllEffectRackPresets(ctx.repo, (presetMetadatas) => {
                        const meta = loading();

                        const presetMeta = presetMetadatas.find(p => p.name === debugFlags.testSoundLabLoadPreset);
                        if (presetMeta) {
                            meta = loadEffectRackPreset(ctx.repo, presetMeta)
                        }

                        return then((meta) => {
                            const playSetings = getCurrentPlaySettings();
                            playSetings.parameters.preset = meta;
                        }, meta)
                    });
                }

                return;
            } 

            if (
                debugFlags.testEditView ||
                debugFlags.testGameplay ||
                debugFlags.testChartSelectView ||
                debugFlags.testCopyModal
            ) {
                const charts = loadChartMetadataList(ctx.repo)
                return then(chart => {
                    const meta = charts.find(c => c.name === debugFlags.testChart);
                    assert(!!meta);

                    setCurrentChartMeta(ctx, meta);
                    if (debugFlags.testEditView) {
                        setViewEditChart(ctx);
                        if (debugFlags.testLoadSave) {
                            setLoadSaveModalOpen(ctx);
                        }
                    } else if (debugFlags.testGameplay) {
                        setViewPlayCurrentChart(ctx);
                    } else if (debugFlags.testChartSelectView) {
                        setViewChartSelect(ctx);
                    }

                    if (debugFlags.testCopyModal) {
                        openChartUpdateModal(ctx, chart, NAME_OPERATION_COPY);
                    }
                }, charts);
            }
        })
    })
}
```

Not bad, but how does it integrate with other things? 
When we're making a third async API, it needs to integrate with the the other two sources of
    async-ness:

- callback based APIs
- promise or event based APIs
- We shal ignore generators because no-one uses them

Specifically, we care about how we can recieve events from callback/promise based APIs and then 
    put them into our own custom event passing system.
Here are some actual examples adapted from this codebase:

```ts
function someIndexedDBThing() {
    const value = loading<IDBDatabase>();

    openRequest.onsuccess = () => {
        const idb = openRequest.result;
        openRequest.result.onclose = (ev) => {
            methods.onUnexpectedlyClosed(ev);
        }
        setValue(value, idb);
    };

    return value;
}

function getEstimatedDataUsage() {
    const val = fromPromise(navigator.storage.estimate());
    return then(val, val => {
        if (!val.usage) return then(undefined);
        return then(bytesToMegabytes(val.usage));
    }, val);
}
```

Not bad at all.
I might just start the 4th rewrite of how we do promises...

## To rewrite a 4th time or not?

I've already refactored how my async stuff works like 4 times. 
Is it really worth doing it again?
Most of the 'damage' is localized to the data repository and IndexedDB.
If I want the indexeddb package to be useable outside my project, do I really
want it to depend on the custom async thing we're making here?
Probably not. <-- actually if my async thing is so much better than promises and callbacks, then probably I *do* want to depend on it.
Those two are probably the first places to try this stuff out,
and then the rest should just naturally fall into place more or less.

Fk it I'll give it a shot.
It's looking very ... promising :D

One of the cool refactors I've unlocked now:

```ts
function loadingFromIdbRequest<T>(req: IDBRequest<T>, errorMessage = "IDB error"): Loading<Result<T>> {
    const loading = newLoading<Result<T>>();
    req.onsuccess = () => setLoadingValue(loading, { value: req.result });
    req.onerror = (err) => {
        logError(err);
        setLoadingValue(loading, { error: errorMessage + ": " + err });
    }
    return loading;
}
```

A lot of code is just disappearing without re-introducing tradeoffs really. 
I like where this is going.

```ts
    if (tables.queue) {
        for (const cb of tables.queue) {
            try {
                cb(val);
            } catch (err) {
                console.error(getAllMetadata, "fahhh ", err);
            }
        }
    }
```

 Aint no way I wrote this code bruh.

Progress update: The indexed-db.ts file was at 682 LOC before the refactor, it is currently at 577 and decreasing. 
Still going nicely ngl.

Next day: Indexeddb is now completed at 533 lines. Not bad.

Before:
```ts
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

```

After:

```ts
export function deleteData<TData, TMetadata>(tx: WriteTransaction, tables: MetadataPairTableDef<TData, TMetadata>, id: ValidKey) {
    const deleteMetadata = deleteOne(tx, tables.metadata, id);
    const deleteData     = deleteOne(tx, tables.data, id);

    const finalizeMetadata = then(_ => {
        filterInPlace(tables.allItemsAsync, m => m[tables.metadata.keyPath] !== id);
    }, deleteMetadata)

    return join([deleteData, finalizeMetadata]);
}
```

Async await version:


```ts
export function deleteData<TData, TMetadata>(tx: WriteTransaction, tables: MetadataPairTableDef<TData, TMetadata>, id: ValidKey) {
    const deleteMetadata = await deleteOne(tx, tables.metadata, id);
    const deleteData     = await deleteOne(tx, tables.data, id);
    filterInPlace(tables.allItemsAsync, m => m[tables.metadata.keyPath] !== id)
}
```

Oh wait but now it isnt parallen anymore, lets try that again:

```ts
export function deleteData<TData, TMetadata>(tx: WriteTransaction, tables: MetadataPairTableDef<TData, TMetadata>, id: ValidKey) {
    const deleteMetadata = deleteOne(tx, tables.metadata, id);
        .then(() => filterInPlace(tables.allItemsAsync, m => m[tables.metadata.keyPath] !== id));
    const deleteData     = deleteOne(tx, tables.data, id);

    return Promise.all([deleteMetadata, deleteData]);
}
```

And our version actually looks nicer, ngl.
There are also some subtle things that we can do that promises cannot do - i.e
we can execute continuations within the same event tick, whereas promises always resolve in the next tick.
This may or may not be important in some usecases.
It occurs to me that since our promises are completely custom, we could implement otel in them...
I would never do this though - it is far to Software Engineering (TM).
