# @barocss/plugin-runtime

Sandboxed WebAssembly plugin runtime for BaroCSS CAD featuring:

- **Content-Hash Approval (`approvalHash` + `archiveHash`)**: Bounded `.zip` + `plugin.json` inspection without compiling or executing guest code; zero permissions by default; runtime byte re-verification rejecting any 1-byte tamper.
- **Strict Sandbox & Resource Caps**: Fresh non-persistent `WebAssembly.Instance` per invocation, zero WASI/network imports (`net` permission unconditionally rejected), deterministic bytecode-instrumented fuel/stack/memory caps under host hard ceilings (`MAX_APPROVED_FUEL`, `MAX_APPROVED_MEMORY_MIB`, `MAX_APPROVED_STACK_DEPTH`).
- **Atomic Scratch Transactions**: Runs guest host commands (`commands.run`) against an isolated scratch copy of `StudioDoc`, poisons transactions on any denied call even if guest code swallows the error, verifies all added/modified features evaluate cleanly, and commits as a single atomic Undo step.
- **Declarative Host UI Slots**: Plugins declare `entries`, `ribbonGroups` (`ribbon_groups`), and JSON Schema `inputSchema` (`input_schema`) rather than shipping untrusted UI widget code.
