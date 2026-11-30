// A series of utils that allow me to avoid using Promises ever.
// The main issues with promises:
// - They make highly concurrent code look serial, and thus prevent TypeScript from catching certain classes of bugs
// - They don't work exactly as you expect them to work. There are times you expect the to do work in the same
//      event tick but they never do I don't think
//
// I suspect that callback-based code can be just as clean as async/await,
// if not cleaner, with the right thought process.

import { assert } from "./assert";

// RUST mentioned?!?
export type Result<T, E=string> = | { value: T; } | { error: E  };

// Allows callsite to choose if they want to treat value not found because it wasn't found
// and value wasn't found because we encountered an error while finding it the same or differently.
export type GetResult<T, E=string> = {
    value?: T | undefined;
    error?: E;
}

// TODO: rename to callback-utils
export type RunningTasks = {
    tasks: Task[];
}

export type Task = {
    name: string;
    t0: number;
};

const globalTaskTracker: RunningTasks = {
    tasks: [],
}

export function getTasks(): RunningTasks {
    return globalTaskTracker;
}

export function trackTask<T>(name: string, loading: Loading<T>, tracker = globalTaskTracker) {
    const task: Task = {
        name: name,
        t0:   performance.now(),
    };

    tracker.tasks.push(task);

    let invoked = false;

    const timeout = setTimeout(() => {
        console.warn("This task is taking a while: ", name);
    }, 3000);

    return then(val => {
        if (!invoked) {
            invoked = true;
            clearTimeout(timeout);

            const idx = tracker.tasks.indexOf(task); assert(idx !== -1);
            tracker.tasks[idx] = tracker.tasks[tracker.tasks.length - 1];
            tracker.tasks.pop();
            console.log("[" + name + "] completed in " + (performance.now() - task.t0) + "ms");
        } else {
            console.error("Continuations shouldn't be invoked multiple times");
        }

        return val;
    }, loading)
}


/**
 * An object representing something that will load in later.
 * It's extremely similar to Promise, except you cannot use `async`/`await`
 * with it.
 * As such, it's concurrent by default rather than sequential by default.
 */
export class Loading<T> /* We deliberately do NOT implpement PromiseLike here */ {
    value: null | { loaded: T } = null;
    callbacks: LoadingCallback<T>[] = [];
}

type LoadingCallback<T> = (value: T) => void;

// It's fine to just use `then` everywhere in user code
function onLoaded<T>(l: Loading<T>, cb: LoadingCallback<T>) {
    if (l.value) {
        cb(l.value.loaded);
    } else {
        l.callbacks.push(cb);
    }
}

export function loadingValue<T>() {
    return new Loading<T>();
}

export function loadedValue<T>(val: T): Loading<T> {
    const result = loadingValue<T>();
    setLoadingValue(result, val);
    return result;
}

export function setLoadingValue<T>(loading: Loading<T>, val: T) {
    if (loading.value) {
        console.warn("Multiple things tried setting this loading value, which is unexpected");
        return;
    }

    loading.value = { loaded: val };
    for (const cb of loading.callbacks) {
        try {
            cb(val);
        } catch(e) {
            console.error(e)
        }
    }
}

export function fromPromise<T>(promise: Promise<T>): Loading<Result<T>> {
    const result = loadingValue<Result<T>>();
    promise
        .then(value => setLoadingValue(result, { value }))
        .catch(error => setLoadingValue(result, { error }));
    return result;
}

export function withDefault<T>(l: Loading<Result<T>>, defaultValue: T): Loading<Loaded<T>> {
    return then((result): T => {
        if ("error" in result) return defaultValue;
        return result.value;
    }, l);
}

// I copied Awaited<T>. Our type can be slightly simpler since Loading<T> is simpler than Promise<T>
type Loaded<T> = T extends null | undefined ? T :
    T extends Loading<infer F> ? 
        Loaded<F> : T;

function unwrapLoading<T>(val: Loading<T> | T, cb: (val: Loaded<T>) => void) {
    const process = (val: Loading<T> | T) => {
        if (val instanceof Loading) {
            onLoaded(val, loaded => process(loaded));
        } else {
            cb(val as Loaded<T>);
        }
    }
    process(val);
}


// We just implemented promise.all from scratch! lets go.
export function then<T extends unknown[], CB extends (...items: T) => unknown, V extends ReturnType<CB>>(
    cb: CB,
    ...vals: { [K in keyof T]: T[K] | Loading<T[K]> }
): Loading<Loaded<V>> {
    const result = loadingValue<Loaded<V>>();

    let processed = 0;
    const args: unknown[] = vals.map(() => undefined);

    for (let i = 0; i < vals.length; i++) {
        unwrapLoading(vals[i],  (loaded) => {
            args[i] = loaded; 
            onProcessed();
        })
    }

    const onProcessed = () => {
        processed += 1;
        if (processed !== vals.length) {
            const value = cb(...args as T) as V;
            unwrapLoading(value, loaded => setLoadingValue(result, loaded));
        }
    }

    return result;
}

export function join<T extends unknown[]>(loadings: { [K in keyof T]: Loading<T[K]> }): Loading<Loaded<T>> {
    // Typescript infers the number of variadic args requried for `then` from
    // the number of args in the callback at the start. 
    // But it then reverse-infers the types of the callback params from the types
    // provided in the variadic args!
    // Thats why then(() => {}, ...loadings) won't work, I think
    return then((...values) => {
        return values as T;
    }, ...loadings)
}
