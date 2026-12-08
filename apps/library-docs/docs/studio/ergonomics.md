# Navigation, Mouse Gestures, Shortcuts & Feature History

Customize CAD camera controls to match the 3D software you already know, trigger frequent modeling and sketch commands with radial mouse gestures, look up any shortcut via `?`, and scrub or group parametric history along the bottom timeline bar.

## 1. Camera navigation presets (`Navigation Preferences`)

Open **Display** in the bottom viewport bar and click **Navigation preferences** (or click the **Nav** chip) to switch camera bindings immediately:

![Navigation Preferences dialog showing all 8 CAD mouse presets (Default, Fusion, SolidWorks, Blender, Creo, NX, Alias, Maya), Free Orbit, Space-hold to Pan, Orbit Around, View Angle Lock, and custom button overrides](/shots/studio/ergonomics/navigation-presets-dialog.jpg)

| Preset | Orbit | Pan | Zoom |
|---|---|---|---|
| `Default` | Right-drag or `Alt`+Left-drag | Middle-drag or `Shift`+Right-drag | Wheel |
| `Fusion` | `Shift`+Middle-drag | Middle-drag | `Ctrl`+Middle-drag or wheel |
| `SolidWorks` | Middle-drag | `Ctrl`+Middle-drag | `Shift`+Middle-drag or wheel |
| `Blender` | Middle-drag | `Shift`+Middle-drag | `Ctrl`+Middle-drag or wheel |
| `Creo` | Middle-drag | `Shift`+Middle-drag | `Ctrl`+Middle-drag or wheel |
| `NX` | Middle-drag | `Shift`/`Alt`+Middle-drag | `Ctrl`+Middle-drag or wheel |
| `Alias` | `Shift`+`Alt`+Left-drag | `Shift`+`Alt`+Middle-drag | `Shift`+`Alt`+Right-drag |
| `Maya` | `Alt`+Left-drag | `Alt`+Middle-drag | `Alt`+Right-drag |

Additional camera options saved automatically in your browser:

- *Free Orbit*: Quaternion trackball rotation smoothly past the north/south poles without gimbal lock.
- *Space-hold to Pan*: Hold <kbd>Space</kbd> + Left-drag anywhere outside text inputs to pan effortlessly on laptops and trackpads.
- *Orbit Around*: Pivot camera rotations around `View center`, `Cursor point`, or `Origin`.
- *View Angle Lock*: Independently lock `Yaw`, `Pitch`, or `Roll` while inspecting drawings or orthographic elevations.
- *Custom overrides*: Remap any `(Left / Middle / Right) + (Shift / Ctrl / Alt)` chord to `Orbit`, `Pan`, `Zoom`, or `Nothing`, and reset individual rows anytime.

## 2. Radial Mouse Gesture Ring & Shortcut Guide (`?`)

Switch to the second tab inside preferences (or open **Display** → **Mouse gesture preferences**) to configure the radial **Mouse Gesture Ring** and **Repeat Last Command**:

![Mouse Gestures & Shortcuts dialog displaying the interactive 8-sector 3D Modeling Ring (Sketch, Extrude, Fillet, Chamfer, Hole, Shell, Measure, Isometric View), Sketch Mode Ring tab, Preset-safe trigger mode, and Repeat Last Command shortcut](/shots/studio/ergonomics/mouse-gestures-panel.jpg)

- *Separate 3D & Sketch rings*: Customize **3D Modeling Ring** (`Sketch`, `Extrude`, `Fillet`, `Chamfer`, `Hole`, `Shell`, `Measure`, `Isometric View`, and 20+ additional modeling commands) independently from **Sketch Mode Ring** (`Line`, `Rectangle`, `Circle`, `Arc`, `Slot`, `Dimension`, `Trim`, `Extend`, etc.).
- *4 or 8 sectors*: Choose compact `4 sectors` or dense `8 sectors`; drag past the deadzone (`24 px`) and release on a wedge to run, or release inside the center deadzone to cancel.
- *Preset-safe trigger*: `Auto (Preset-safe)` automatically picks `Alt + Right-drag` when plain Right-drag is bound to orbit, or click `Use Right-drag for Gesture Ring` to dedicate plain Right-drag directly.
- *Repeat Last Command*: Press <kbd>Shift</kbd> <kbd>R</kbd> (rebindable) or click the repeat pill at the bottom-left of the viewport to rerun the previous modeling command immediately.
- *Full Shortcut Guide*: Press <kbd>?</kbd> anywhere in Studio to open the workspace-organized keyboard cheat sheet (`Design`, `Assemble`, `Draw`, `Manufacture`, `Simulate`, `Render`, `Variants ⌥V`, `AI ⌘L`, `Search ⇧⌘K`, `Quick-Fit`).

## 3. Feature History Bar, Rollback & Feature Groups

The chronological timeline bar along the bottom of the Design viewport shows every parametric feature in evaluation order:

![Feature History Bar with the HISTORY GROUPS popover open to filter steps, create named collapsible feature groups (1. Box through 5. Cylinder), and scrub the yellow Rollback bar handle](/shots/studio/modeling/feature-history-groups.jpg)

- *Yellow Rollback Bar*: Drag the vertical yellow bar at the end of the timeline backward (or right-click any feature tile and choose **Roll back to here**) to inspect the part at an earlier state or insert new upstream features before downstream fillets and shells. Choose **Roll to the end** to restore full history.
- *Right-click Feature Context Menu*: Right-click any history tile to run **Edit**, **Edit sketch**, **Export sketch DXF**, **Explode text**, **Edit in 3D sketch**, **Suppress** / **Unsuppress**, **Remove History**, **Move earlier**, **Move later**, **Roll back to here**, or **Delete** (<kbd>Del</kbd>).
- *Feature Groups & Filtering*: Click **Groups** at the left of the timeline to filter steps by name or organize ranges of features (for example `Base`, `Mounting Holes`, `Fillet Pass`) into named display groups with **Add Group**.

## Related guides

- [Tour of the studio](/studio/tour)
- [Selection system: Point, Edge, Face, Body & Multi-Pick](/studio/modeling/selection-system)
- [Direct Modeling, Pivot Face & History-Free Editing](/studio/modeling/direct-modeling)
