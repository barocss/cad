# Assemblies and mates

An assembly is a document that places other parts as instances, positioned by mates or by typed values. The document's
own bodies are the **base part**.

## Live walkthrough: Planetary Gearbox assembly, mates & steps

<ModelingVideo
  src="/videos/studio/assemblies/assemble-mates-explode.mp4"
  poster="/shots/studio/assemblies/stage-01-gearbox-assembly.jpg"
  caption="Assemble workspace walkthrough on a 6-part Planetary Gearbox: inspect the assembled housing and gears, scrub the continuous 0–100% Explode slider while opening the 2-step Mate guide (Concentric), and step through sequenced build instructions in Steps."
/>

![Assembled 6-part Planetary Gearbox in the Assemble workspace showing Ring Housing base, Sun Gear 18T, three Planet Gears 15T, Planet Carrier, and the Assemble command ribbon](/shots/studio/assemblies/stage-01-gearbox-assembly.jpg)

## Placing parts

- **Insert part** in the top bar places another `.bcad` as an instance.
- **Library** inserts catalogue parts and snaps them by their interfaces.
- Pick an instance in the **Browser** to open its panel: its definition, its bodies and volume, **Duplicate** and
  **Remove**.
- Drag an instance with its gizmo along an axis or round one, or type its position. Undo puts it back.

## Shared definitions and revisions

Copies of a part share one definition. The instance panel says so, for example `Rev A · shared by 2`.

- Load a newer file with **New revision file**. The panel shows **Revision waiting**, and nothing changes until you
  click **Accept Rev B**. Then every copy takes the new revision where it stands. **Keep Rev A** keeps the current one.
- **Make independent** gives one copy a definition of its own, so later revisions of the shared one leave it as it is.

### Editing parts in place (`Edit part`)

Select any placed instance in the **Assemble** workspace and click **Edit part** in its inspector panel to edit the underlying part definition *directly in assembly context*:

- Surrounding parts and sibling instances stay visible as *see-through ghost geometry* in their exact assembled positions so you can align holes, clearances, or feature depths visually against mating hardware.
- A floating status bar (`Editing <part> · shared by N`) appears at the top of the viewport with **Finish**, **Cancel**, and **Details** (saving and opening other files are temporarily paused until you exit in-place editing).
- Clicking **Finish** commits your feature edits to the shared definition and updates every linked instance in one undoable step; clicking **Cancel** prompts **Discard** or **Keep editing** so accidental clicks never lose work.

![In-place editing Cube 1 (shared by 2) in the Assemble workspace with translucent surrounding assembly parts and the top Editing status bar showing Finish, Cancel, and Details](/shots/studio/assemblies/in-place-edit-bar.jpg)

## Mates

A mate ties a face of one part to a face of another. The **Mates** panel lists them; pick one to edit or delete it.
To add one, pick a face that stays, then a face on the part to move.

The base part and grounded parts stay fixed. If the second part is fixed and the first is free, their roles swap;
two fixed parts cannot be mated. Typed placement is solved against the existing mates, so it cannot override them.

| Mate | What it holds |
|---|---|
| **Coincident** | Two flat faces on one plane, a straight edge on a plane, or two straight edges on one line |
| **Distance** | Two flat faces at a distance |
| **Angle** | Two flat faces at an angle |
| **Concentric** | Axes aligned for cylinders, cones, circular edges or straight edges; or two spheres with one centre |
| **Tangent** | A cylinder touching a plane or another cylinder; or a sphere touching a plane |
| **Lock** | One part fixed to another |
| **Fastened** | Connector origins together, with their Z and X directions aligned by default; no free motion |
| **Ball** | Connector origins together; three rotations remain free |
| **Universal** | Connector origins together, with the fixed connector's Z perpendicular to the moving connector's X; two rotations remain free |
| **Cam** | A follower's flat face riding a cam's lobe, from a face of the cam: see [Robots](/studio/robots#the-joint-tree) |
| Path mate | A moving part constrained to follow a 3D curve or edge path |
| Slot mate | A pin or face constrained to translate along a bounded slot |
| Gear / Rack-and-Pinion / Screw | Mechanical motion link mates coupling rotation-to-rotation or rotation-to-translation ratios |

Distance inputs use mm; angle inputs run from 0° to 180°, inclusive. Both must be finite numbers.

Only compatible kinds are admitted. **Cam** is also admitted when the moving face is flat. Where offered, **Mate flip** changes the
side or orientation for the chosen kind. Ball and universal mates do not offer this option. The panel's **Freedom** line says what the picked part can still do: fixed
in place, placed by typed numbers, or the motion its mates leave free. A mate that can't be solved is refused, and
**Mate refused** says why.

### Connector joints

**Fastened**, **Ball** and **Universal** use a connector frame at each reference. Each frame supplies an origin
and directions. Fastened aligns both frames by default; mate-level flip reverses Z while keeping X aligned.
Ball aligns only their origins. Universal holds the origins together
and keeps the fixed frame's Z direction perpendicular to the moving frame's X direction.

Choose **Universal** when the connection must retain two rotations about axes attached to the two parts.
Without a lock, the supported solve handles one universal mate on the moving part. Combining it with other mates
on that part needs a coupled solve and is reported as an unmet mate. Do not treat that placement as solved.
A lock keeps its captured placement; the universal mate is then checked at that placement.

Universal does not accept a distance, alternate angle, pitch, ratio, relative pose, limits or mate-level flip.
Ball also rejects those options. Fastened rejects the same options except flip. Unsupported options are refused
with `VALUE`; they are not silently ignored. Connector settings and mate-level options are separate.

A solved universal placement does not yet provide a robot joint. Its two-axis robot decomposition is unsupported,
so it cannot be used as a supported robot motion or export. See [Robots](/studio/robots) for motion limits.

### Connector settings

For a mate kind that supports connectors, each reference can store connector settings in `at`.
`point` selects a supported point on its geometry:
`centre` on faces, `start` or `end` along a cylinder or cone's computed axis span, `apex` on a cone,
and `start`, `mid` or `end` on a straight edge. An arc also supports these three points when its endpoints are known.
The default is `mid` for a straight edge and `centre` for other geometry.

Connector `flip` reverses local Z first. `turn` then rotates about that Z in degrees. Finally, `offset` moves the
origin by three distances in mm along the resulting local X, Y and Z axes. These settings do not replace mate-level
flip. Editing a connector keeps its reference's persistent name and signature; removing it removes only `at`.
An unavailable point gives `CONNECTOR_POINT`. Missing computed face centres or axis spans give
`CONNECTOR_UNAVAILABLE`; the solver does not substitute an arbitrary point.

### Face and edge references

The reference table includes planar, cylindrical, spherical and conical faces, plus straight and circular edges.
The mate editor labels them as a sphere or socket, cone or conical seat, straight edge, arc edge or circular edge.
The agent reads the table with `assembly.get` and `faces_of`, then passes the persistent name in each mate end's
`face` field to `assembly.add_mate`. Edge names join their two face names with `|`. This does not add direct vertex
references or a new viewport edge-picking workflow.

The base part's plane and axis datums also appear under persistent names `datum:<id>`. A plane datum supplies a
plane; an axis datum supplies an axis with its fitted radius, or zero when no radius is stored. Point datums are
not mate targets. A datum connector's `centre` uses the datum origin when it has no face centre or axis span.

A cone or edge supplies an axis for a concentric mate; it does not impose contact along its whole shape. Two
concentric spheres share a centre and retain three rotations. A sphere tangent to a plane retains three rotations
and two slides. Unsupported pairs, such as a cone tangent to a circular edge, are refused with `MATE_FACES`.

Spheres, cones and edges are classified from the B-rep with finite geometric samples and tolerance checks. This is
not a proof that every arbitrary NURBS surface has one of those shapes. Stored signatures are checked on reopening.
An assembly mate can be valid while its motion is unsupported: a sphere/plane tangent is refused by the motion tree
with `MOTION_UNSUPPORTED`; unsupported loop mates use `LOOP_MATE_UNSUPPORTED`.

The agent locks a part with `assembly.lock` (`part`, `to`): a lock mate that keeps the part where it stands in the
other's coordinates, proposed for you to accept as its other assembly changes are.

### Coupled mate DOF and contradiction diagnostics

When multiple mates act together on a moving instance, the assembly solver tracks coupled degrees of freedom (DOF) across the combined constraints rather than checking each mate in isolation. If a new or edited mate contradicts an earlier constraint, Studio surfaces the conflicting mate pair and recovery options while keeping the last accepted assembly placement intact.

The freedom that mates leave is also what makes a mechanism move. [Robots](/studio/robots) reads the mates as joints.

## Interference and clearance

![Interference: a cylinder through a box, with the overlap's volume](/shots/studio/assemblies/interference.jpg)

### Collision-aware dragging (**Contact Stop**)

Enable **Contact Stop** (inside the bottom viewport Snap & inspection tools or inline in the **Move** HUD) to prevent interpenetration while positioning parts interactively:

- *Stops cleanly on contact*: As you drag a part or assembly gizmo handle toward another solid or enclosure wall, movement halts right at the physical contact boundary and renders live contact markers on the touching faces.
- *Configurable clearance margin*: Type a minimum **Contact clearance (mm)** standoff (default `0` mm) to maintain an intentional assembly air gap while dragging.

- **Interference** finds where bodies overlap and by how much. For example, a cylinder through a box gives
  `Box ∩ Cylinder` and its overlap volume.
- **Clearance**, in the dock's **Preview & analysis**, classes every pair of bodies and draws it on the model:

  | State | Meaning |
  |---|---|
  | designed | A contact the design intends, such as a key in its keyseat |
  | touching | Faces meet with no gap |
  | overlap | The bodies overlap, with the volume |
  | near | Closer than the clearance threshold |
  | clear | Farther than the threshold |

## Exploded view

- Use the **Explode** preset button in the viewport bar (`0`, `×0.5`, `×1`, `×2`) or drag the adjacent continuous `0%–100%` **Explode** slider to separate assembly parts smoothly while inspecting internal clearances or selecting occluded faces.
- When creating a mate with **Add mate**, the right-hand **Mates** panel guides you through **Step 1 of 2** (reference face or axis that stays) → **Step 2 of 2** (mating face that moves) with one-click mate type pills (**Auto**, **Coincident**, **Concentric**, **Offset**).

![Planetary Gearbox exploded to 75 percent via the continuous Explode slider with the 2-step Concentric Mate creation guide active](/shots/studio/assemblies/stage-02-mate-guide-explode.jpg)

- Open **Steps** from the Assemble ribbon to author sequenced build instructions (**New step from selection**, **Play**, **Repeat**, **Seek**, **Capture view**, and per-step **Explode**). Selecting a step isolates only the parts introduced up to that stage so technicians can verify each sub-assembly clearly.

![Assembly Steps panel showing Step 1 of 3 (Seat Sun Gear in Housing) isolating the base Ring Housing and cyan Sun Gear with Play, Seek, and Explode controls](/shots/studio/assemblies/stage-03-steps-explode.jpg)

**Explode** spreads the parts apart for display; each click steps the factor (`×0.5`, …), and the last turns it off.
The placements don't change, so mates and exports are unaffected.

## Variants

An assembly can have **inputs**, each driving a few things explicitly, and **variants**, named sets of input values.

**Variants**, among the inspect tools, opens the **Variants** card in the dock:

- **The list.** **Master** and each variant, the active one marked. **Show** shows one; **×** deletes a variant.
- **Showing a variant.**
  - It is regenerated from the master, and the master isn't changed.
  - While it is shown, every modelling edit is refused: commands, the feature editor's **Apply**, moving placed parts,
    and **Parameters** edits. The message is **Can't change the part now**, with
    `Showing <name>: show the master to edit.` **Show the master** goes back.
- **The inputs.** Each input's value, with what it drives under it. Editing values doesn't write anything yet: the card
  counts the values that differ.
  - **Save these values as…** and **Save** keep them as a new variant.
  - **Update** writes them into the variant shown.
  - **Reset to** drops the edits.
- **Unmet mates.** A mate the shown variant leaves unmet is listed, its reason behind a click.
- **Undo.** Saving, updating, deleting and switching each go through the same action the agent uses, and are one
  undoable step.

With no inputs yet, the card says so. Inputs are added by the agent's `assembly.inputs`, or written in the document.
A part's own configurations stay in **Parameters** (see [Parameters and configurations](/studio/parameters)).

- **The agent's actions:**
  - `assembly.inputs` sets the inputs. It changes the assembly's structure, so at L1 and L2 the agent proposes it, and
    from L3 it applies.
  - `assembly.variants` sets the named variants and which one is active. It applies from L2, and is proposed at L1.
  - The agent's summary of the part (`query.summary`) includes its variability.

  See [Tools](/agent/tools) and [Proposals and autonomy](/agent/proposals).
- **In code:** `@barocss/cad-model/assembly/variability` regenerates a variant from the inputs: `variantOf` takes its
  values and `variantNamed` its name.

- **Inputs.** An input has a name, a type (`number`, `boolean` or `choice`), an optional unit (`mm` or `deg`) and
  range, and a default. It drives one or more targets:
  - a part's **parameter**, as `scale · value + offset`;
  - a feature's **suppression**, when the value is the one given;
  - **which part** a placed instance uses, per choice: like another instance's part, or a part from a shipped library;
  - a **mate's** distance or angle.
- **The master is the default.** The document as saved is the variant where every input is at its default.
  - A variant is made from the master by setting what its values drive, then solving the mates again.
  - It is never stored as a model of its own, and the master is never changed.
  - With every value at its default, the master itself comes back.
- **What is refused.** The inputs are checked against the document, each refusal with its code:
  - two inputs with one name, or a variant naming an input that isn't there (`[INPUT_NAME]`);
  - a value outside its type or range (`[INPUT_RANGE]`), or a choice that isn't offered (`[INPUT_CHOICE]`);
  - an input that can't drive its target (`[INPUT_TYPE]`), or a target that isn't there (`[INPUT_TARGET]`);
  - two inputs driving one target (`[INPUT_CONFLICT]`);
  - a master that isn't what the defaults give (`[INPUT_DEFAULT]`);
  - a variant name that isn't there (`[VARIANT_UNKNOWN]`).

  See [Refusal codes](/reference/refusals).

## Assembly cut (`assembly-cut`)

Use **Assembly cut** (from the **Assemble** workspace or Command Palette <kbd>Space</kbd>) to machine a through-hole, dowel bore, or pocket directly across one or more placed part instances *in assembly context*:

- *Preserves part definitions*: The cut lives on the assembly rather than modifying the source `.bcad` part file — ideal for match-drilled plates, pinned shaft-and-collar assemblies, or post-weld machining.
- *Scope & selection*: Select the target placed instances in the viewport or assembly tree, run **Assembly cut**, and set the profile position, diameter/size, and depth in the Assembly Cut HUD.
- *Downstream outputs*: Assembly cuts appear automatically in assembly drawings, interference checks, mass totals, and STEP / 3MF exports.

## STEP assembly verification and PCB revision diff {#step-assembly-verification-and-pcb-revision-diff}

Whenever you open a multi-part STEP assembly (such as an ECAD PCB assembly exported from KiCad or Altium), the right-hand inspector automatically shows the **STEP ASSEMBLY CHECK** card:

- *Completeness & bounds check*: Reports declared units (flagging unit mismatches), total occurrence count, world bounding box, total volume, and a status pill (`VERIFIED`, `INCOMPLETE`, or missing-model count).
- *Manifest & enclosure fit checks*: Click **Load manifest…** to compare imported STEP occurrences against a PCB manifest JSON (mounting holes and component refdes presence), or load an enclosure fit spec to verify mounting-hole alignment and connector port clearances with a live 3D fit overlay.
- *PCB revision diff*: Load a newer PCB STEP revision and manifest directly inside the card to inspect added, removed, or moved components, resolve origin offsets or component identities, and apply the updated revision onto the target assembly instance without breaking downstream mates.


