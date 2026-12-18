---
description: Guidelines for writing code using observables and deriveds.
---

## Core Usage

```ts
class MyService extends Disposable {
	private readonly _myData1 = observableValue(/* always put `this` here */ this, /* initial value */ 0);
	private readonly _myData2 = observableValue(/* always put `this` here */ this, /* initial value */ 42);

	// Deriveds can combine/derive from other observables/deriveds
	private readonly _myDerivedData = derived(this, reader => {
		// Use observable.read(reader) to access the value and track the dependency.
		return this._myData1.read(reader) * this._myData2.read(reader);
	});

	private readonly _myDerivedDataWithLifetime = derived(this, reader => {
		// reader.store is cleared just before the derived re-evaluates or becomes unobserved.
		return reader.store.add(new SomeDisposable(this._myDerivedData.read(reader)));
	});

	constructor() {
		super();

		this._register(autorun(reader => { // like mobx autorun, runs immediately and on change
			const data = this._myData1.read(reader); // pass reader to track the dependency
			console.log(data);
			// reader.store and reader.delayedStore are also available here
		}));
	}

	getData(): number {
		return this._myData1.get(); // use get() if you don't have a reader, but avoid it inside reactive code since dependencies are not tracked
	}

	setData1(): void {
		this._myData1.set(42, undefined); // second parameter is the transaction (undefined when updating a single observable)
	}

	setData2(): void {
		transaction(tx => {
			// Batch synchronous updates with transaction so observers are only notified once.
			this._myData1.set(42, tx);
			this._myData2.set(43, tx);
		});
	}
}
```

## Most Important Symbols

Import observable APIs via `src/vs/base/common/observable.ts` (see `src/vs/base/common/observableInternal/index.ts` for all exported observable utilities, and `src/vs/base/common/equals.ts` for equality comparers):

* `observableValue` / `observableValueOpts` - mutable observable values (use `observableValueOpts` for custom `equalsFn`)
* `disposableObservableValue` - mutable observable that owns and disposes its disposable value
* `derived` / `derivedOpts` / `derivedDisposable` - lazy computed observables (`derivedOpts` for custom `equalsFn`; `derivedDisposable` when returning a disposable directly)
* `autorun` - reaction that runs immediately and on every tracked change
* `runOnChange` / `runOnChangeWithStore` - reaction that runs only when the observable changes after registration
* `transaction` - batches synchronous updates to prevent glitches and redundant notifications
* `observableFromEvent` / `observableFromEventOpts` - bridges a VS Code `Event` to a state observable
* `observableSignalFromEvent` - bridges a VS Code `Event` to a signal that always invalidates on fire
* `observableSignal(...): IObservable<void>` - manual invalidation signal; call `.trigger(tx)` to notify
* `recomputeInitiallyAndOnChange` / `keepObserved` - keeps a lazy observable subscribed without another consumer
* `mapObservableArrayCached` - maps an observable array while caching per-item outputs and `DisposableStore`s

## Key Patterns and Pitfalls

### 1. Avoid glitches with `transaction`
Whenever multiple observables are synchronously updated together, wrap the `.set(...)` calls in `transaction(tx => ...)` so downstream `derived`s and `autorun`s never observe half-updated state and only recompute once.

### 2. Choose the right observable value type
* Use `observableValue(owner, initialValue)` for regular values.
* Use `disposableObservableValue(owner, initialValue)` when storing disposable values — it automatically disposes the previous value when a new one is set and disposes the current value when the observable itself is disposed (similar to `MutableDisposable`).

### 3. Structural equality (`derivedOpts` / `observableValueOpts` / `observableFromEventOpts`) over reference sentinels
* Default equality is strict `===` (`strictEquals`). Any `derived` returning arrays or plain objects (`?? []`, `.map()`, `.filter()`, `{ ... }`) notifies downstream observers on every recomputation unless it uses `derivedOpts({ owner: this, equalsFn }, reader => ...)` with `arrayEquals`, `arrayEqualsC(...)`, `structuralEquals`, or a custom comparator from `src/vs/base/common/equals.ts`. Use `observableValueOpts` and `observableFromEventOpts` the same way when setting or projecting non-primitive values.
* Do not rely on shared `const emptyX = []` sentinels as a substitute for `equalsFn`. Sentinels depend on call-site discipline across every branch and still fail whenever upstream produces a fresh `[]` or an equal non-empty array.

```ts
private readonly _visibleItems = derivedOpts(
	{ owner: this, equalsFn: arrayEquals },
	reader => this._items.read(reader).filter(item => item.isVisible)
);
```

### 4. Don't conflate state observables with event invalidation
* Use `observableFromEvent(owner, event, valueComputer)` (or `observableFromEventOpts` with `equalsFn`) when tracking projected state that should notify only when the computed value actually changes.
* Use `observableSignalFromEvent(owner, event)` when dependent computations must re-run every time the event fires regardless of value stability (e.g., workspace folder changes where a folder reference may be unchanged but derived path calculations need fresh context).
* Keep state observables deduplicated. When consumers must react to an occurrence that may leave projected state unchanged (e.g., a registry reload with zero open items or a reconnect snapshot), expose a dedicated `Event` or `observableSignalFromEvent` rather than keeping a state observable unstable so `Event.fromObservableLight` fires.

### 5. `reader.store` vs `reader.delayedStore` vs `derivedDisposable`
* `reader.store` disposes *before* the next recomputation (and when the observable becomes unobserved).
* `reader.delayedStore` disposes *after* the next recomputation finishes (and when unobserved). Use `reader.delayedStore` for ref-counted subscriptions or holds so unchanged holds acquire their new ref before releasing the old one and never drop to refcount `0` between recomputations.
* Use `derivedDisposable(this, reader => ...)` when a derived returns a disposable value directly — it automatically disposes the previously returned value before recomputation and when the last observer is removed.

### 6. Cold/lazy semantics and `.get()` traps
* `derived` is lazy: when its last observer is removed, it unsubscribes from all dependencies, drops its cached value, and disposes `reader.store` and `reader.delayedStore`.
* Calling `.get()` on an unobserved `derived` computes once and immediately disposes its `reader.store` and `reader.delayedStore` — never rely on `.get()` to keep subscriptions or resources alive.
* When a `derived` must remain active without another consumer, keep it observed with `recomputeInitiallyAndOnChange` (evaluates eagerly and on every change) or `keepObserved` (keeps cache and subscriptions alive on demand). Both work as standalone functions or fluent methods (`obs.recomputeInitiallyAndOnChange(this._store)` / `obs.keepObserved(this._store)`).

### 7. Reacting only to changes vs initial + changes
* `autorun` runs immediately on registration and on every subsequent change.
* `runOnChange` (and `runOnChangeWithStore` when per-change cleanup is needed) skips the initial value and runs only when the observable *changes* after registration.

### 8. `mapObservableArrayCached` caveats
* `mapObservableArrayCached(owner, items, map, keySelector?)` reuses per-item mapped outputs and their `DisposableStore`s across updates for matching items, disposing a store only when its item is removed or the observable becomes unobserved.
* Internally it allocates a new output array on every recomputation and uses strict `===`, so any change notification from `items` notifies downstream observers even when every mapped element is unchanged. Keep `items` stable and pair with `derivedOpts({ owner: this, equalsFn: arrayEquals })` (or `arrayEqualsC(...)`) when downstream array stability matters.

### 9. Avoid subscription churn inside `derived`
* Acquiring subscriptions or creating `observableFromEvent` / `observableSignalFromEvent` inside a `derived` that also reads fast-changing state tears down and re-subscribes on every update.
* Isolate subscription acquisition in its own `derived` that depends only on subscription-identity inputs (e.g., connection, URI, active flag), and read fast-changing state in a separate downstream `derived` or `autorun`.
