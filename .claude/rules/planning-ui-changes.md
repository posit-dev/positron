---
paths:
  - src/**/*.tsx
  - src/**/*.css
  - src/vs/workbench/contrib/positron*/**/*.ts
  - src/vs/workbench/browser/positron*/**/*.ts
---

# Planning UI changes

What a plan for a UI change must cover before any code is written. UI here means anything users see or work with: panes, views, editors, menus, dialogs, and the commands behind them.

Use this when the change adds, removes, or conditionally shows UI, or adds or changes an action. Skip it for purely visual tweaks.

Most UI bugs come from a few questions the plan never asked. Where does focus go when the control the user just used disappears? What happens to state when a setting flips or a count goes from 1 to 2? What does a service call return when the user cancels? The sections below turn those questions into lists and tables. Each row becomes a test.

Each section states the pattern first, then gives a real bug as an example. The examples so far come from the console tab list work (posit-dev/positron#8912). When a bug from another feature fits a section better, add it or swap it in.

## 1. Entry points and focus

An action can run from several places, and each place may need its own answer for where focus goes. When an action removes the control the user just used, focus must move somewhere on purpose. When the user ran it from somewhere else, focus usually stays where it was.

List every action the change adds or changes. For each one, list every place it can run from: the Command Palette, a view title menu, a context menu, a keybinding, a button, a dropdown. Then list what disappears when it runs, and where focus goes afterward.

Example, from the console tab list:

| Action | Runs from | What disappears | Focus goes to |
|---|---|---|---|
| Hide Tabs | Tab context menu | The tab that had focus | The active console's input |
| Hide Tabs | Command Palette, with an editor focused | Nothing the user is in | Stays in the editor |
| Delete, last console | The console's delete button | The button, with the console | The Console view, not the page |

Read the rows across, not down. The console work had six focus bugs, and each one was a missing row in this table.

[accessibility.md](accessibility.md) says focus must have somewhere to go. This table is how a plan applies that rule.

## 2. State across transitions

When UI appears, disappears, or changes size, the first render after the change often uses values from before it. That one render can unmount a component, squeeze a layout, or measure text at the wrong width, and the damage stays after the values catch up.

A transition is any change after which the UI shows something different or lays it out differently. To find them, look for every value the code compares against: a count, a width, a setting, a mode, a loading state. Each place the result of a comparison flips is a transition, in both directions. Common ones are a list going from empty to one item, from one item to several, and past a limit where it starts to scroll, wrap, or collapse. The limit can be any number. If tabs overflow at 16, then 15 -> 16 is a transition and 3 -> 4 is not. Also include each setting the change reads turned off and back on, and the app starting with that setting already off.

For each transition, write down what must survive: mounted components, widths, scroll position, measured text, selection.

Examples, from the console tab list, where the tab list shows only with two or more consoles:

- Hiding the tab list set the console's width to the full width. When the tab list came back, its first render was squeezed, and the tabs hid their names for good.
- After a later change, the first time a second console appeared, the console pane rendered at width 0 for one frame. A guard unmounted it, and the user lost their input and scroll position.

## 3. Wrapped calls

A service call can fail, or the user can cancel it, and the UI must not act as if it succeeded. Bugs here show up as focus moving to the wrong place, or a control left disabled.

When the change calls into a service, read the method's doc comment. Note what it returns or throws when the call fails or the user cancels. Then say what the UI does in each case.

Example: `IRuntimeSessionService.deleteSession` returns `false` when the user cancels deleting a busy session. The console's delete helper ignored that and reported success. So focus moved as if the console was gone, and a disabled button never turned back on.

## 4. The history of guards you touch

A condition that looks odd was often added to fix a bug. If the change edits code around a condition, check where the condition came from with `git blame`, and read the commit or issue that added it. Then check that the change keeps the bug fixed.

Example: the console pane's `width > 0` guard came from posit-dev/positron#6845. Knowing that would have flagged the unmount bug in section 2 during planning.

## 5. Platform and rule checks

Behavior that works on one platform can break on another, and the rule files record many of these differences. Check the plan against the rule files it touches, especially [accessibility.md](accessibility.md), [keybindings.md](keybindings.md), and [react.md](react.md). Note any platform differences the plan depends on.

Example: Windows and Linux fire a `contextmenu` event for Shift+F10 and the Menu key, but macOS does not. The console tab list opened its menu twice on Windows because the plan handled the keys on every platform.

## 6. Tests and review

- Write one test per table row before writing the code. A row that can only be checked in the full app, such as text measured by real layout, gets an e2e check. Otherwise use a Vitest test.
- Make each test fail without its fix at least once, so you know it guards the bug.
- Run an adversarial review on the plan itself, before any code, with the [plan review prompt](#plan-review-prompt). Reviewing only the code finds the same kinds of bugs again in every round.

## Plan template

Copy this block into the plan and fill in every part. If a part does not apply, write "none" and the reason, so a reviewer can tell it was checked and not skipped.

```markdown
## UI checks

### Entry points and focus

| Action | Runs from | What disappears | Focus goes to | Test |
|---|---|---|---|---|
| | | | | |

### Transitions

- <transition>: <what must survive>. Test: <test name>

### Wrapped calls

- `<Service.method>`: on failure, <what the UI does>. On cancel, <what the UI does>.

### Guards touched

- `<condition>` in `<file>`: added by <commit or issue> to fix <bug>. Still fixed because <reason>.

### Rule files and platforms

- <rule file or platform>: <what the plan does about it>
```

## Plan review prompt

Give this prompt to a fresh subagent that has not seen the conversation. A reviewer who saw the plan being written shares its blind spots. Replace `<plan path>` before you send it.

```text
Review the UI plan at <plan path>. Do not read conversation history, notes, or memory files.

Read .claude/rules/planning-ui-changes.md, then the code the plan changes. Find what the
plan's "UI checks" section is missing:

- Each place every action can run from: the Command Palette, view title menus, context
  menus, keybindings, buttons, and dropdowns. Each needs its own "Focus goes to" answer.
- Transitions: every value the code compares against (a count, a width, a setting, a
  mode) and each point where the result flips, in both directions. That includes limits
  such as the count where a list starts to scroll, and the app starting with a setting
  already off. Each needs what must survive.
- The failure and cancel results of every service method the plan calls.
- Where each condition the plan edits around came from (git blame), and whether the plan
  keeps that bug fixed.
- Rule files under .claude/rules/ and platform differences the plan depends on.

For each missing row, name the code that shows the case can happen. Leave out cases the
code makes impossible. Do not review the plan's wording or code style.
```
