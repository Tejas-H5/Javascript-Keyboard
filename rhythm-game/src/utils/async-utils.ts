// A series of utils that allow me to avoid using Promises ever.
// The main issues with promises:
// - They make highly concurrent code look serial, and thus prevent TypeScript from catching certain classes of bugs
// - They don't work exactly as you expect them to work. There are times you expect the to do work in the same
//      event tick but they never do I don't think
//
// I suspect that callback-based code can be just as clean as async/await,
// if not cleaner, with the right thought process.

import { assert } from "./assert";

// Don't forget to continue your continuations
export type Done = number & { readonly __ThenResult: unique symbol };
export type Then<T> = (value: T) => Done;
// Callbacks should return this to explicitly indicate that no further continuations need to be called.
export const DONE = undefined as unknown as Done;
// Use These in places where it looks like we should have called a continuation, but we didn't on purpose:
export const CANCELLED = DONE;
export const DONE_ALREADY = DONE;
export const DONE_LATER = DONE;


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

export function trackTask<T>(name: string, then: Then<T>, tracker = globalTaskTracker): Then<T> {
    const task: Task = {
        name: name,
        t0:   performance.now(),
    };

    tracker.tasks.push(task);

    let invoked = false;

    const timeout = setTimeout(() => {
        console.warn("This task is taking a while: ", name);
    }, 3000);

    return (val: T) => {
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

        return then(val);
    }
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

export function loading<T>() {
    return new Loading<T>();
}

export function loaded<T>(val: T) {
    const result = loading<T>();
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
    const result = loading<Result<T>>();
    promise
        .then(value => setLoadingValue(result, { value }))
        .catch(error => setLoadingValue(result, { error }));
    return result;
}

export function withDefault<T>(l: Loading<Result<T>>, defaultValue: T): Loading<T> {
    return then(result => {
        if ("error" in result) return defaultValue;
        return result.value;
    }, l);
}

// We just implemented promise.all from scratch! lets go.
export function then<T extends unknown[], V>(
    cb: (...items: T) => V,
    ...vals: { [K in keyof T]: T[K] | Loading<T[K]> }
): Loading<V> {
    const result = loading<V>();

    let processed = 0;

    const onProcessed = () => {
        processed += 1;
        if (processed === vals.length) {
            const args = vals.map(v => {
                if (v instanceof Loading) {
                    return v.value!.loaded;
                } 
                return v;
            }) as T;
            const value = cb(...args);
            setLoadingValue(result, value);
        }
    }

    for (const value of vals) {
        if (value instanceof Loading) {
            onLoaded(value, () => onProcessed());
        } else {
            try {
                onProcessed();
            } catch(e) {
                console.error(e);
            }
        }
    }

    return result;
}

export function join<T extends unknown[]>(loadings: { [K in keyof T]: Loading<T[K]> }): Loading<T> {
    // Typescript infers the number of variadic args requried for `then` from
    // the number of args in the callback at the start. 
    // But it then reverse-infers the types of the callback params from the types
    // provided in the variadic args!
    // Thats why then(() => {}, ...loadings) won't work, I think
    return then((...values) => {
        return values as T;
    }, ...loadings)
}
