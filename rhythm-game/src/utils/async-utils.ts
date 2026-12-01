// A series of utils that allow me to avoid using Promises ever.
// See the async await devlog for more info.

import { assert } from "./assert";

// RUST mentioned?!?
export type Result<T, E=string> = | { value: T; } | { error: E  };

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

export function trackTask<T>(name: string, loading: Loading<T>, tracker = globalTaskTracker): Loading<T> {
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
    }, loading) as Loading<T>
}


/**
 * An object representing something that will load in later.
 * It's extremely similar to Promise, except you cannot use `async`/`await`
 * with it.
 * As such, it's concurrent by default rather than sequential by default.
 *
 * ======== WARNING: details for nerds =========
 *
 * const y = (b: boolean): Loading<string | number> => {
 *      if (b) {
 *          return loadedValue("a")
 *      }
 *      return loadedValue(0)
 *  }
 *
 *  In order for this to work, T must be 'covariant'.
 *  Idk what that means, but basically T should always be in an 'output' position.
 *  That way, Loading<A> | Loading<B> can widen to Loading<A | B>.
 *
 *  Callbacks on the otherhand, like `(val: T) => void` put T into an 'input' position,
 *  so the typescript compiler can no longer widen the generic type since it will break
 *  the type of input that the callbacks expect.
 *
 *  We get around this by declaring callbacks in an implementation class,
 *  and only exposing this interface everywhere! (Supposedly this is how Promise does it).
 *  Thankyou google AI for explaining this one.
 */
export interface Loading<T> {
    value: null | { readonly loaded: T };
}

export function mustGetLoadedValue<T>(l: Loading<T> | null | undefined) {
    if (!l) {
        throw new Error("Expected load to have at least started");
    }
    if (!l.value) {
        throw new Error("Expected load to have completed");
    }
    return l.value.loaded;
}

class LoadingImpl<T> implements Loading<T> {
    value: null | { readonly loaded: T } = null;

    #callbacks: LoadingCallback<T>[] = [];

    onLoaded(cb: LoadingCallback<T>) {
        if (this.value) {
            cb(this.value.loaded);
        } else {
            this.#callbacks.push(cb);
        }
    }

    setLoadingValue(val: T) {
        if (this.value) {
            console.warn("Multiple things tried setting this value, which is unexpected");
            return;
        }

        this.value = { loaded: val };
        for (const cb of this.#callbacks) {
            try {
                cb(val);
            } catch(e) {
                console.error(e)
            }
        }
    }
}

type LoadingCallback<T> = (value: T) => void;

// It's fine to just use `then` everywhere in user code

export function loadingValue<T>(): Loading<T> {
    return new LoadingImpl<T>();
}

export function loadedValue<T>(val: T): Loading<T> {
    const result = new LoadingImpl<T>();
    result.setLoadingValue(val);
    return result;
}

export function setLoadingValue<T>(loading: Loading<T>, val: T) {
    if (loading instanceof LoadingImpl) {
        loading.setLoadingValue(val);
    } else {
        throw new Error("You might have two copies of this module loaded")
    }
}

export function fromPromise<T>(promise: Promise<T>): Loading<Result<T>> {
    const result = new LoadingImpl<Result<T>>();
    promise
        .then(value => result.setLoadingValue({ value }))
        .catch(error => result.setLoadingValue({ error }));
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
        if (val instanceof LoadingImpl) {
            val.onLoaded(loaded => process(loaded));
        } else {
            cb(val as Loaded<T>);
        }
    }
    process(val);
}


// We just implemented promise.all from scratch! lets go.
export function then<T extends unknown[], CB extends (...items: T) => unknown, V extends ReturnType<CB>>(
    continuation: CB,
    ...vals: { [K in keyof T]: T[K] | Loading<T[K]> }
): Loading<Loaded<V>> {
    const result = new LoadingImpl<Loaded<V>>();

    let processed = 0;
    const args: unknown[] = vals.map(() => undefined);

    for (let i = 0; i < vals.length; i++) {
        unwrapLoading(vals[i],  (loaded) => {
            args[i] = loaded; 
            onProcessed();
        })
    }

    function onProcessed() {
        processed += 1;
        if (processed === vals.length) {
            const value = continuation(...args as T) as V;
            unwrapLoading(value, loaded => result.setLoadingValue(loaded));
        }
    }

    return result;
}

export function unwrapResult<T, E>(result: Loading<Result<T, E>>): Loading<Loaded<T> | undefined> {
    return then(result => {
        if ("error" in result) {
            console.error(result.error);
            return undefined;
        }
        return result.value;
    }, result);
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
