# VS Code Container Wrapper

A Docker CLI that runs its commands with Apple's [`container`](https://github.com/apple/container) CLI, so that tools written for Docker, like the Dev Containers CLI, can run containers with Apple's containerization on macOS. It covers the commands that the Dev Containers CLI and VS Code's Dev Container launcher run, not all of Docker's.

The folder is self-contained: it uses only Node.js built-in modules, so it can move to its own package.

## Running it

`containerWrapper.sh` is the executable to pass as the Docker path, e.g. `devcontainer up --docker-path <folder>/containerWrapper.sh`. `containerWrapperLaunch.ts` exports its name and the environment variable of the runtime for tools that launch it. It runs `containerWrapperMain.js` with:

- `VSCODE_CONTAINER_WRAPPER_NODE`: the Node.js runtime, e.g. VS Code's executable, which the script runs with `ELECTRON_RUN_AS_NODE=1`. Without it, `node` on the `PATH`.
- `VSCODE_CONTAINER_WRAPPER_CONTAINER_PATH`: Apple's `container` CLI. Without it, `container` on the `PATH` or in `/usr/local/bin`. VS Code finds the CLI the same way and passes the one it found, so that it starts Apple's services and runs all commands with the same CLI.

Apple's services must run (`container system start`), and Apple's `container` needs macOS 26 on Apple silicon.

`-v` prints `VS Code Container Wrapper version …, Apple container version …`. The Dev Containers CLI treats a CLI as Docker unless that output names Podman or WSLc.

## How Docker's commands map to Apple's

- `ps`, `inspect`, `volume ls` and `volume inspect` read Apple's JSON, filter it and print Docker's objects, evaluating `--format` templates (a subset of Go's text/template, see `goTemplate.ts`). Containers of Apple's own plugins, like its image builder, are left out.
- `run` and `create` convert Docker's options to Apple's (see `translateArgs.ts`). Apple has no `--sig-proxy` or `--attach`, so the wrapper runs attached containers itself: with `--sig-proxy=false`, a signal to the wrapper ends Apple's client and leaves the container running. Each container is a VM: one without `--memory` or `--cpus` gets a quarter of the host's memory (2 to 8 GiB) and all its CPUs, rather than Apple's 1 GiB. A VM doesn't return memory freed inside it to the host until it restarts, so each container gets less than Docker Desktop's one VM for all containers, which defaults to half the host's memory.
- Apple's `run` and `create` reject a label whose value contains `=`, and drop a trailing one, which the Dev Containers CLI's `devcontainer.metadata` label has whenever the configuration does, e.g. in a command or mount. The wrapper stores such a value escaped and lists its key in the container's `vscode.container-wrapper.escaped-labels` label; when it reads containers, it unescapes the listed labels and leaves out that label.
- `events` lists the containers every 500 ms and reports `create`, `start`, `die` and `destroy`, since Apple's CLI has no events.
- `buildx` fails, so the Dev Containers CLI builds features without BuildKit's named build contexts, which `container build` lacks. `build` maps to `container build`, which loads the image into Apple's image store.
- `exec`, `logs`, `pull` and attached `run` pass the wrapper's standard input and output through. Apple's errors are translated to Docker's, e.g. "No such container".

## Limits

Docker Compose, `--privileged` (approximated with all capabilities), devices, GPUs and host networking are not supported. Options that would restrict a container or build in a way that Apple's CLI can't, like a seccomp or AppArmor profile, `no-new-privileges`, another runtime or a build's `--network none`, fail rather than letting it run without the restriction; `--security-opt` values that only turn off one of Docker's defaults, like `seccomp=unconfined`, are left out with a warning. A volume can't be mounted by two running containers at once: each container is a VM, and a volume is a disk image.

## Keeping up with the Dev Containers CLI

`dockerCLITypes.d.ts` is the Dev Containers CLI's description of every Docker command, option and fixed option value it runs, of the conditions under which it runs them (e.g. only with BuildKit or Podman), and of the fields it reads from Docker's objects. The wrapper is checked against it at compile time (see `devContainersCli.ts`): its commands and the option tables of the CLI's commands are declared with `devContainersCliCommands` and `devContainersCliOptions`, which name each command or option that the CLI sends to the wrapper and the wrapper doesn't parse as the CLI passes it, and the `inspect` and event objects it prints satisfy the CLI's types. `devContainersCliConditions` says which conditions hold for the wrapper, which leaves out what the CLI never sends it. The tests also sample every command, option and fixed value, run each sample through the wrapper and list the ones it ignores or rejects.

The file is a copy until VS Code updates to a CLI release that ships it; to update it, copy the release's `dist/spec-shutdown/dockerCLITypes.d.ts` over it, below its header.
