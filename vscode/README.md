# Robo NQC for VS Code

Program the **fischertechnik Robo Interface** (2004, item 93293) in
[NQC – Not Quite C](https://github.com/BrickBot/nqc) from VS Code. The compiler
and the simulator are included; nothing else has to be installed.

* Syntax highlighting, completion and hover help for NQC and `robo.nqh`
* Compile errors in the editor while you type
* **Simulator**: run a program without the interface
* **Online mode**: the program runs on the PC and controls the real motors and
  inputs over USB, with live values
* **Download**: the program runs on the interface by itself, without the PC

USB works on **macOS** (Intel and Apple Silicon), without a driver. The editor
functions and the simulator don't depend on the system.

## Install

Take `robo-nqc.vsix` from the artifacts of the latest
[CI run](https://github.com/bengeisler/ft-robo-nqc/actions/workflows/ci.yml)
(a ZIP file; unpack it), then in VS Code: *Extensions* view → `…` →
*Install from VSIX…*, or

```sh
code --install-extension robo-nqc.vsix
```

## Use

1. Open a `.nqc` file, or run *Robo NQC: Open an Example* from the command
   palette.
2. Choose how to run it with the ▷ menu at the top right of the editor:

| Command | The program runs | Motors and inputs |
|---|---|---|
| Run in the Simulator | on the PC | simulated, in the panel |
| Run Online | on the PC | real, USB cable needed |
| Download to the Interface and Start | on the interface | real, USB cable only for the download |

3. ⏹ stops it. The status bar item *Robo: …* offers all actions.

Close the browser IDE and ROBO Pro first: only one program can use the
interface at a time.

**Where programs are stored.** RAM is empty again after switching off;
Flash 1 and Flash 2 keep the program, and the *Prog* button on the interface
starts it. The extension asks before it replaces a program in flash.

**While a program runs on the interface** the extension sends nothing over USB,
because that can disturb the program. So there are no live values, and VS Code
doesn't notice when the program ends: *Check whether the program still runs*
asks the interface once. When a program ends, the red LED blinks: once =
finished, 2 = no program, 3 = invalid program, 4 or more = runtime error.

**Messages, sounds and `SetUserDisplay()`** appear in the panel in the
simulator and in online mode. Programs on the interface don't have them yet.

### Settings

| Setting | Meaning |
|---|---|
| `roboNqc.programSlot` | where downloads go: `ask`, `ram`, `flash1`, `flash2` |
| `roboNqc.swapMotorDirection` | swap forward and reverse in online mode |
| `roboNqc.checkWhileTyping` | show errors while typing, or only after saving |
| `roboNqc.includePaths` | more folders for `#include` |

## Build it yourself

The extension uses the compiler, the VM and the programs for the interface
from this repository (see the [main README](../README.md) for the tools):

```sh
make wasm web-nqc                    # clang, emscripten
make robo                            # or tools/m32c-make.sh robo (Docker)
cd vscode && npm ci
npm test                             # with a simulated interface
npm run package                      # robo-nqc.vsix
npm run test:vscode                  # the .vsix in a real VS Code
```

| Folder | Content |
|---|---|
| `src/compiler.ts`, `robot.ts`, `session.ts` | compiler, USB, running programs; independent of VS Code |
| `src/extension.ts`, `language.ts`, `panel.ts`, `media/` | the VS Code side |
| `language/` | API list (completion, hover, highlighting) and grammar |

The USB protocol and the VM bindings are shared with the browser IDE
(`../web/robousb.js`, `robovm.js`, `rvmimage.js`).
