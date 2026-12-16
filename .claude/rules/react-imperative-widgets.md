---
paths:
  - src/**/*.tsx
---

# Wrapping VS Code widgets in React

How to put a VS Code widget, such as `CodeEditorWidget`, `FindInput`, `ReplaceInput`, or `InputBox`, inside a React component. These widgets are plain TypeScript classes. You create one with `new` or `createInstance`, it builds its own DOM inside a container you give it, and you control it with method calls (`setValue()`, `focus()`). React does not know what the widget does inside that container, so the component has to connect the two by hand. Each rule below prevents a bug that this connection can cause.

Reuse a VS Code widget when it already does the job. It brings keybindings, context keys, history, and accessibility that a React rewrite would have to copy and keep in step with upstream.

## Pick who owns the value

Decide this first. It sets how much of the rest you need.

- **The widget owns it (uncontrolled).** React seeds the widget once at creation. Callers read the current value through the component's handle when they need it, and remount the component with a new `key` to start over. No value flows back down from React, so nothing can overwrite what the user typed. Example: `EditableCodeEditor` in `src/vs/workbench/browser/positronComponents/editableCodeEditor/editableCodeEditor.tsx`.
- **React owns it (controlled).** The widget reports each change up through a callback prop, and the component pushes the prop back down into the widget. This is needed only when something other than the widget can change the value, for example a command that fills the find field from the editor selection. Example: `PositronFindInput.tsx` and `PositronReplaceInput.tsx` in the notebook find widget. Today nothing but the inputs themselves writes their values, so they could own them, but they are built to allow another writer.

Prefer the widget owning the value. Choose React owning it only when another writer exists or is planned.

## The rules

### React renders an empty container and nothing inside it

```tsx
return <div ref={containerRef} className='find-input-container' />;
```

React keeps a record of every element it rendered and uses it to update or remove them later. If React also renders children into the widget's container, the widget's DOM and React's DOM share one node, and each side breaks the other's record. Put siblings outside the container, not inside it.

### Create the widget in an effect, and dispose everything in its cleanup

The container exists only after React mounts it, so an effect is the first place you can create the widget. Put the widget and everything else the effect creates into one `DisposableStore`, and dispose the store in the cleanup.

```tsx
useEffect(() => {
	const disposables = new DisposableStore();
	const input = disposables.add(new ContextScopedFindInput(containerRef.current, ...));
	// Subscribe to events here (next rule).
	setFindInput(input);
	return () => disposables.dispose();
}, [containerRef, contextKeyService, contextViewService]);
```

The dependency list decides when React tears the widget down and builds a new one. List only values that need a new widget, usually services. Read everything else, such as options and the starting value, once at creation.

In development, React's Strict Mode mounts each component, unmounts it, and mounts it again, to catch cleanup bugs. If the cleanup disposes exactly what the effect created, this works without extra code.

### Subscribe to widget events in the same effect that creates it

The widget accepts input from the moment it exists. Calling `setState(widget)` does not re-render right away. React schedules a render for later. Any code that waits for that render before it subscribes leaves a gap in which the user can type, click, or press keys, and no listener sees it.

Do not split creation and subscription. One version of the notebook find widget created the widget in one effect and subscribed in a child component that mounted on the next render. In e2e tests, Playwright filled the Replace field inside that gap, the text was never recorded, and Replace used an empty string (posit-dev/positron#17746).

### Read the latest callbacks through a ref

The widget's listeners live as long as the widget. The callback props they call do not. The parent usually creates them inline:

```tsx
<PositronReplaceInput onValueChange={value => replaceText.set(value, undefined)} />
```

That arrow function is a new function object every time the parent renders, even though its code is the same. React compares effect dependencies by identity (`Object.is`), so a callback in a dependency list makes the effect run again on every parent render. For the creation effect, that would rebuild the widget on every keystroke.

So keep callbacks out of the creation effect's dependencies. Store the latest props in a ref on every render, and have the listeners read the ref when they fire:

```tsx
const propsRef = useRef(props);
propsRef.current = props;

useEffect(() => {
	// ...create input...
	disposables.add(input.onInput(() => propsRef.current.onValueChange(input.getValue())));
}, [/* services only */]);
```

A ref is one object that React keeps for the component's whole life, so the listener sees whatever the last render put in `.current`. Do not ask callers to wrap their callbacks in `useCallback` instead. The component cannot enforce it, and one caller who forgets brings the bug back.

React 19.2's `useEffectEvent` does the same job, but the repo's `eslint-plugin-react-hooks` (5.2.0) does not recognize it and reports a missing dependency. Use the ref until the plugin is upgraded.

### Push props down only when they differ (React owns the value)

When React owns the value, a small effect copies each prop into the widget. Compare first, so the write does not move the cursor or fire the widget's change event for nothing:

```tsx
useEffect(() => {
	const newValue = value || '';
	if (findInput && findInput.getValue() !== newValue) {
		findInput.setValue(newValue);
	}
}, [findInput, value]);
```

This effect writes the prop over whatever the widget shows. If the prop is ever behind what the user typed, it erases the user's text. The previous rule keeps the prop current, which is why the two rules go together.

These effects need the widget, so keep it in state (`useState`) and let the render after creation run them. If no effect needs the widget, as when the widget owns the value, keep it in a ref and skip the extra render.

### Expose commands through `useImperativeHandle`

Some actions are commands, not state: focus the field, select its text, read the editor's current code. Expose them on the component's ref and pass them straight to the widget. Guard for the time before the widget exists:

```tsx
useImperativeHandle(ref, () => ({
	focus() { findInput?.focus(); },
}), [findInput]);
```

### Let pending work be cancelled

Anything the effect starts that finishes later, such as a `Delayer` that saves input history after a pause, must handle being cancelled when the component unmounts. Disposing a `Delayer` rejects its pending promise with a cancellation error. Catch it, and report any other error:

```tsx
historyDelayer.trigger(() => input.inputBox.addToHistory()).catch(err => {
	if (!isCancellationError(err)) {
		onUnexpectedError(err);
	}
});
```

Without the catch, closing the widget within the delay leaves an unhandled rejection, and Vitest fails the run on it.

## Testing

Test the gap between creation and the next render directly. In an RTL test, have a parent effect type into the widget's input and fire an `input` event. A parent's effect runs after the child's effects and before the next render. Then check both the value React received and the value the field shows. See `src/vs/workbench/contrib/positronNotebook/test/browser/contrib/find/positronReplaceInput.vitest.tsx`.
