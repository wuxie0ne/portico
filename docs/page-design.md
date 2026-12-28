# Page design review

[Product direction](direction.md) · [Browser boundaries](internals/browser.md) · [Testing](testing.md)

**Review draft.** Use this guide to challenge a change to an existing screen or a new feature. The safety and continuity requirements come from [existing decisions](decisions.md). Layout recommendations and the pilot below are proposals. This document describes no new runtime behavior or automated checks.

## Start with the next action

A person returns from a phone to two panes with the same title on different machines. Can they point to the destination of their next keystroke, tell whether input is allowed, and find what needs attention? Make the work itself the largest, most stable surface. Spend permanent space only on information or controls that earn it through frequent use or the cost of a mistake.

Resolve conflicts in this order.

1. Protect the target, permissions, unsaved work and the meaning of an action.
2. Preserve orientation, keyboard and touch access, and the ability to return.
3. Make the current task easy to scan and perform.
4. Refine density, consistency and visual character within those limits.

For an existing screen, identify the habit that must survive. For a new feature, show where someone will discover it without knowing a shortcut, and which existing surface could own it. Compare the same task before and after. A spacing adjustment needs evidence about the affected area. A new permanent toolbar needs a comparison of available working space.

## Place the work

Choose by the relationship to the user's current work. A change in width can change the presentation while retaining that relationship.

| User need | Starting surface | Contract |
| --- | --- | --- |
| Continue work in parallel | Workspace pane | Identify the target, active pane and input permission. Preserve terminal rows and columns across incidental state changes. |
| Find, compare or manage several objects | List, optionally with detail | Keep filters, grouping, selection and scroll position together. Let a narrow view return from detail to the same row. |
| Configure the environment | Grouped settings or a management page | Group by what changes and who is affected. Keep global preferences distinct from machine and account actions. |
| Inspect the current object | Attached inspector or an explicitly opened view | Show its source and whether it follows selection. A pinned file keeps its host, path and revision through a focus change. |
| Find a command or make a bounded decision | Temporary picker or dialog | Name the action and target, support dismissal, and return focus. A docked tool must allow focus to leave. |
| Change one record | Inline control or editor | Keep the record visible and protect its draft. Show the consequence before a risky change. |

Separate **back to source**, **close this view**, **return to workspace** and **stop the underlying process**. Record the entry, cancel, completion and source-disappeared paths. Restore the original selection, filter and scroll anchor where they still exist. If the opener disappeared, choose a predictable surviving sibling or the owning list. Avoid moving focus after the user has moved on. Shortcut and pointer entries share the same action and permission checks. A shortcut may have a different return destination.

## Compose the page

Sketch the page with plain text before assigning colors. In reading order, identify the object and scope, the task, its controls and any supporting evidence. Remove one decorative layer and check whether ownership is still clear.

- **Frame.** Align the title, section starts and content on a small set of common edges. Keep page actions at the page boundary and row actions with the object. Use the same edge for the same navigation purpose across peer pages. A terminal can use its existing tab and pane bars.
- **Hierarchy.** A decision usually needs one visually dominant action. An overview can have none. A second shortcut can stay quiet. A task header and its empty state should not compete with identical filled buttons. Visual prominence, initial focus and the Enter key have distinct owners. Async list arrival must not silently redirect Enter.
- **Identity.** Reserve stable places for identity and changing activity. Test three sessions with the same directory and program, default names in three different projects, and identical labels across hosts. Keep the distinguishing part visible before truncation. Preserve path endings where useful. Provide the full target before a consequential action. Keep routing based on IDs. Respect the privacy of background notifications.
- **Rhythm.** Keep related controls closer than unrelated groups. Align values and compare like quantities in columns. Prefer shared rows and dividers inside a group. Give a boundary to an independently meaningful scope such as the sessions of one host. Avoid nesting panels simply to add contrast.
- **Type.** Start from the existing page, section, body, control and secondary text roles. Use weight and position before adding sizes. Use tabular figures for changing numbers and monospace for literal endpoints or code. Preserve user-selected terminal and editor metrics. Important distinctions must survive removing color and enlarging text.
- **Color and motion.** Identify selection, focus, permission and severity separately. Keep routine information quiet. Color the smallest relevant element and include a non-color cue. Use distinct theme values for foreground emphasis and filled controls. Reserve illustration and optional decorative emoji for infrequent, low-risk moments. Animate a change only when it explains continuity. Honor reduced motion and keep hit targets stationary.
- **Language.** Use short object names and specific verbs. Distinguish actions with different consequences. Put recovery next to the problem and keep diagnostics available on demand. Verify English and Chinese with real glyphs. Ensure touch and assistive technology can reach information otherwise conveyed by hover.

## Make room under pressure

Design for the available container, including a split desktop pane. First protect the target, current choice, input safety, return path and essential action. Allow a title to wrap or give filters a separate line. Collapse occasional grouping controls into a labeled choice showing the current value. Move secondary actions to a discoverable menu before sacrificing readable type or touch area. Compare touch controls to the existing 44 CSS pixel Ports targets. Avoid a second implementation of the same task for phones.

Give each scrollable region a purpose and a keyboard path out. Code, terminal grids and tab strips may need local horizontal travel. Reveal the active item and signal overflow. An unclipped document can still hide a selected filter inside a nested scroller. Check against its nearest clipping ancestor. When a keyboard appears or the layout changes, keep the draft and the active control reachable.

## Design the transitions

| Situation | Expected behavior |
| --- | --- |
| Loading, empty or filtered out | Distinguish pending data, no objects, no matches and inability to read. Offer creation or clearing a filter only where it helps. |
| Repeated activation or slow write | Guard duplicate submission of the same pending mutation immediately. Preserve intentional repeats such as arrow keys. Show progress locally if still pending. Keep geometry, selection, scroll and focus stable. Ports uses a 200 ms delay for its switch. |
| Confirmed result | Update visible state in place. Use brief local feedback for invisible effects such as a clipboard write. |
| Failure or uncertain delivery | Preserve the draft and the path to recovery. Recheck the original target. A transient receipt must not erase a warning that still matters. Never replay interrupted terminal input. |
| Stale or unavailable data | Clear misleading values and severity. The latest host round trip excludes application echo and painting. A listening socket says nothing about service health. |
| Background refresh, reconnect or target change | Bind work to the original target and lifetime. An old response cannot update the new target or steal focus. Treat input permission and terminal readiness separately. |

## Review at the layer that can fail

Use the smallest relevant subset of these checks. The linked scenarios are starting points. Extend them for new guarantees.

| Risk | Evidence to ask for |
| --- | --- |
| Wrong recipient or duplicate effect | A strict TypeScript transition test where applicable, then the actual resulting file, request or PTY input. Try a delayed response with two targets. See [file writes](../tests/write_e2e.py) and [recovery](../tests/terminal_recovery_e2e.py). |
| Broken entry, exit or keyboard behavior | Keyboard and touch walkthroughs covering return, a missing opener and focus moved during a request. Check accessible names and roles. See [pane return](../tests/pane_return_e2e.py) and [launch](../tests/pane_start_e2e.py). |
| Shift or clipping | Compare control bounds, focus, scroll and the active choice before, during and after a delayed update. Check the relevant narrow container and long labels. See [Ports](../tests/ports_e2e.py). |
| Misleading hierarchy or excessive decoration | Human review of the same task with realistic data, light and dark themes and a narrow view. Ask someone to locate the target, predict the next action and identify any blocker without prompting. |
| New shared behavior | Name affected consumers. Keep state transitions in their strict TypeScript owner, browser effects at the UI boundary and shared presentation in role-based CSS. Exercise a second consumer before generalizing a page shell. See [browser ownership](internals/browser.md). |

For terminal routing or recovery, distinguish browser events, socket messages and bytes received by the PTY. Exercise locked and writable pages, a second pane and interrupted input. A request alone cannot prove delivery.

Wrong-target, missing or duplicate effects, loss of drafts, inaccessible essential controls and silently redirected input block the change. Review visual exceptions against the task and record the reason and a condition to revisit. A blanket pixel ban, a count of primary buttons or a screenshot alone cannot decide these cases.

### Short review record

- **Task and scope** — What will the user do, where will they find it, and what existing behavior must survive?
- **Placement and hierarchy** — Which object owns it? What stays visible when space runs out? Which competing element becomes quieter?
- **Transition and return** — Where do focus, selection, draft and pending work go on success, failure, cancellation and a target change?
- **Evidence** — What specific failure would reject the design? Which check or observation demonstrates the result? What remains unverified?

### Proposed first pilot

Start with Settings and Ports. Make machine management and port forwarding discoverable together on the first settings screen. Keep direct command access. Evaluate returning to the original filtered overview when it was the source, alongside the existing Settings and workspace paths. Verify that an external listener's exposure is clear before enabling and the switch stays in place. Do not change transport or permissions for this experiment.

Use a common leading edge for the title, section headings and first labels. Keep the navigation action on the trailing edge. On narrow screens the two destinations stack, the related reset action follows its heading, and the field moves below its label. These sketches show ordering and alignment, leaving the final styling open.

```text
Wide settings                                      Narrow settings
Settings                                Close      Settings             Close
─────────────────────────────────────────────      ──────────────────────────
Machines and gateway                               Machines and gateway
Manage hosts    ›      Port forwarding      ›      Manage hosts             ›
                                                   Port forwarding          ›
Workspace                                          Workspace
Language        [ English ]   Navigation  [ … ]     Language
                                                   [ English                ]
Terminal appearance            Reset defaults      Navigation
Font            [ … ]         Font size   [ … ]     [ …                      ]
                                                   Terminal appearance
Account and security                               Reset defaults
…                                                  Font
                                                   [ …                      ]
```

Then test the same rules against session identity in the sidebar and overview. Revisit the terminal toolbar only with a baseline for visible rows, columns and keyboard delivery. If the pilot needs a global router or a change in default Enter behavior, narrow it and review that trade-off separately.
