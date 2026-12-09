/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

#![cfg(unix)]

use std::ffi::{OsStr, OsString};
use std::fs::{self, File};
use std::io::{self, Read, Write};
use std::os::fd::{AsRawFd, FromRawFd, RawFd};
use std::os::unix::ffi::{OsStrExt, OsStringExt};
use std::os::unix::fs::PermissionsExt;
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, ExitStatus, Stdio};
use std::ptr;
use std::sync::mpsc;
use std::thread;
use std::time::{Duration, Instant};

const IO_TIMEOUT: Duration = Duration::from_secs(10);
const CLEAR_SEQUENCE: &[u8] = b"\x1b[2J\x1b[H";
const INSTALL_PROMPT: &[u8] = b"Install GitHub Copilot CLI? [y/N] ";
const WAIT_ON_ERROR_PROMPT: &[u8] = b"Press Enter to close this terminal. ";

struct PtyProcess {
	master: File,
	child: Child,
	process_group: i32,
	transcript: Vec<u8>,
	reaped: bool,
}

impl PtyProcess {
	fn spawn(
		arguments: &[OsString],
		path: &OsStr,
		current_directory: &Path,
		environment: &[(&str, &OsStr)],
	) -> Self {
		let (master, slave) = open_pty().expect("create PTY");
		configure_terminal(slave).expect("configure PTY");
		set_nonblocking(master).expect("make PTY master nonblocking");

		let stdin = duplicate_file(slave).expect("duplicate PTY stdin");
		let stdout = duplicate_file(slave).expect("duplicate PTY stdout");
		let stderr = duplicate_file(slave).expect("duplicate PTY stderr");
		let mut command = Command::new(env!("CARGO_BIN_EXE_copilot"));
		command
			.args(arguments)
			.current_dir(current_directory)
			.env("PATH", path)
			.env("PREFIX", current_directory.join("copilot-install"))
			.stdin(Stdio::from(stdin))
			.stdout(Stdio::from(stdout))
			.stderr(Stdio::from(stderr));
		for (name, value) in environment {
			command.env(name, value);
		}
		unsafe {
			command.pre_exec(|| {
				if libc::setsid() == -1 {
					return Err(io::Error::last_os_error());
				}
				if libc::ioctl(libc::STDIN_FILENO, libc::TIOCSCTTY as _, 0) == -1 {
					return Err(io::Error::last_os_error());
				}
				if libc::tcsetpgrp(libc::STDIN_FILENO, libc::getpid()) == -1 {
					return Err(io::Error::last_os_error());
				}
				Ok(())
			});
		}
		let child = command.spawn().expect("spawn shim in PTY");
		unsafe {
			libc::close(slave);
		}

		Self {
			master: unsafe { File::from_raw_fd(master) },
			process_group: child.id() as i32,
			child,
			transcript: Vec::new(),
			reaped: false,
		}
	}

	fn wait_for(&mut self, marker: &[u8]) {
		let deadline = Instant::now() + IO_TIMEOUT;
		while !contains_bytes(&self.transcript, marker) {
			if let Some(status) = self.try_wait().unwrap_or_else(|error| {
				self.fail(&format!("wait for marker failed: {error}"));
			}) {
				self.fail(&format!(
					"process exited with {status} before marker {:?}",
					String::from_utf8_lossy(marker)
				));
			}
			self.read_ready(deadline);
		}
	}

	fn write(&mut self, bytes: &[u8]) {
		let deadline = Instant::now() + IO_TIMEOUT;
		let mut offset = 0;
		while offset < bytes.len() {
			match self.master.write(&bytes[offset..]) {
				Ok(0) => self.fail("PTY input closed while writing"),
				Ok(written) => offset += written,
				Err(error) if error.kind() == io::ErrorKind::WouldBlock => {
					self.poll(libc::POLLOUT, deadline)
				}
				Err(error) => self.fail(&format!("write PTY input failed: {error}")),
			}
		}
	}

	fn wait_for_exit(&mut self) -> ExitStatus {
		let deadline = Instant::now() + IO_TIMEOUT;
		loop {
			self.drain();
			if let Some(status) = self.try_wait().unwrap_or_else(|error| {
				self.fail(&format!("wait for process failed: {error}"));
			}) {
				self.drain();
				return status;
			}
			self.poll(libc::POLLIN, deadline);
		}
	}

	fn transcript(&self) -> &[u8] {
		&self.transcript
	}

	fn try_wait(&mut self) -> io::Result<Option<ExitStatus>> {
		let status = self.child.try_wait()?;
		if status.is_some() {
			self.reaped = true;
		}
		Ok(status)
	}

	fn read_ready(&mut self, deadline: Instant) {
		self.poll(libc::POLLIN, deadline);
		self.drain();
	}

	fn poll(&self, events: i16, deadline: Instant) {
		let remaining = deadline.saturating_duration_since(Instant::now());
		if remaining.is_zero() {
			self.fail("PTY deadline expired");
		}
		let milliseconds = remaining.as_millis().min(i32::MAX as u128) as i32;
		let mut descriptor = libc::pollfd {
			fd: self.master.as_raw_fd(),
			events,
			revents: 0,
		};
		let result = unsafe { libc::poll(&mut descriptor, 1, milliseconds.max(1)) };
		if result == 0 {
			self.fail("PTY deadline expired");
		}
		if result == -1 {
			let error = io::Error::last_os_error();
			if error.kind() != io::ErrorKind::Interrupted {
				self.fail(&format!("poll PTY failed: {error}"));
			}
		}
	}

	fn drain(&mut self) {
		let mut buffer = [0_u8; 4096];
		loop {
			match self.master.read(&mut buffer) {
				Ok(0) => return,
				Ok(read) => self.transcript.extend_from_slice(&buffer[..read]),
				Err(error)
					if error.kind() == io::ErrorKind::WouldBlock
						|| error.raw_os_error() == Some(libc::EIO) =>
				{
					return;
				}
				Err(error) if error.kind() == io::ErrorKind::Interrupted => {}
				Err(error) => self.fail(&format!("read PTY output failed: {error}")),
			}
		}
	}

	fn fail(&self, message: &str) -> ! {
		panic!(
			"{message}\nPTY transcript:\n{}",
			String::from_utf8_lossy(&self.transcript)
		);
	}
}

impl Drop for PtyProcess {
	fn drop(&mut self) {
		if !self.reaped {
			unsafe {
				libc::killpg(self.process_group, libc::SIGKILL);
			}
			let _ = self.child.wait();
			self.reaped = true;
		}
	}
}

#[test]
fn unix_pty_preserves_prompt_and_cli_interaction() {
	let root = tempfile::tempdir().expect("create PTY test directory");
	let empty_path = root.path().join("empty-path");
	let cli_path = root.path().join("cli-path");
	let working_directory = root.path().join("working");
	let state = root.path().join("state");
	fs::create_dir_all(&empty_path).expect("create empty PATH");
	fs::create_dir_all(&cli_path).expect("create CLI PATH");
	fs::create_dir_all(&working_directory).expect("create working directory");
	fs::create_dir_all(&state).expect("create state directory");

	let mut prompt = PtyProcess::spawn(
		&[OsString::from("--vscode-shim"), OsString::from("clear")],
		empty_path.as_os_str(),
		&working_directory,
		&[],
	);
	prompt.wait_for(INSTALL_PROMPT);
	assert!(
		prompt.transcript().starts_with(CLEAR_SEQUENCE),
		"attached terminal was not cleared\n{}",
		String::from_utf8_lossy(prompt.transcript())
	);
	prompt.write(b"n\n");
	let prompt_status = prompt.wait_for_exit();
	assert_eq!(prompt_status.code(), Some(0), "{:?}", prompt.transcript());

	write_executable(&cli_path.join("copilot"), compatible_cli_script());
	let redirected = run_redirected(
		&[OsString::from("--vscode-shim"), OsString::from("clear")],
		cli_path.as_os_str(),
		&working_directory,
		root.path(),
	);
	assert_eq!(
		(
			redirected.0.code(),
			contains_bytes(&redirected.1, CLEAR_SEQUENCE),
			redirected.2,
		),
		(Some(0), false, Vec::<u8>::new())
	);

	let native_argument = OsString::from_vec(b"native-\xff".to_vec());
	let arguments = vec![
		OsString::from("--vscode-shim"),
		OsString::from("clear"),
		OsString::new(),
		OsString::from("with spaces"),
		native_argument,
	];
	let mut cli = PtyProcess::spawn(
		&arguments,
		cli_path.as_os_str(),
		&working_directory,
		&[
			("COPILOT_SHIM_TEST_STATE", state.as_os_str()),
			("COPILOT_SHIM_TEST_ENV", OsStr::new("inherited")),
		],
	);
	cli.wait_for(b"CLI_READY\n");
	cli.write(b"synchronized-input\n");
	cli.wait_for(b"CLI_STDERR_EXACT\n");
	let cli_status = cli.wait_for_exit();

	let mut expected_arguments = Vec::new();
	for argument in &arguments[2..] {
		expected_arguments.extend_from_slice(argument.as_bytes());
		expected_arguments.push(0);
	}
	let expected_cwd = fs::canonicalize(&working_directory)
		.expect("canonicalize working directory")
		.into_os_string()
		.into_vec();
	assert_eq!(
		(
			cli_status.code(),
			read(&state.join("stdin")),
			read(&state.join("environment")),
			read(&state.join("arguments")),
			trim_newline(read(&state.join("cwd"))),
			contains_bytes(
				cli.transcript(),
				b"CLI_READY\nCLI_STDOUT_EXACT\nCLI_STDERR_EXACT\n"
			),
		),
		(
			Some(47),
			b"synchronized-input".to_vec(),
			b"inherited".to_vec(),
			expected_arguments,
			expected_cwd,
			true,
		),
		"PTY transcript:\n{}",
		String::from_utf8_lossy(cli.transcript())
	);
}

#[cfg(not(target_os = "linux"))]
#[test]
fn unix_pty_install_offers_profile_update_and_launches_without_refreshing_path() {
	for accept_profile in [false, true] {
		let root = tempfile::tempdir().expect("profile test directory");
		let home = root.path().join("home");
		let working = root.path().join("working");
		let state = root.path().join("state");
		let tools = root.path().join("tools");
		let shim = root.path().join("copilotCli");
		let legacy = root.path().join("legacy");
		let prefix = root.path().join("install prefix");
		for directory in [
			&home,
			&working,
			&state,
			&tools,
			&shim,
			&legacy,
			&prefix.join("bin"),
		] {
			fs::create_dir_all(directory).expect("fixture directory");
		}
		fs::copy(env!("CARGO_BIN_EXE_copilot"), shim.join("copilot")).expect("copied Rust shim");
		write_executable(
			&legacy.join("copilot"),
			include_bytes!("fixtures/legacy/posix-launcher.sh"),
		);
		std::os::unix::fs::symlink("/bin/bash", tools.join("bash")).expect("Bash");
		write_executable(
			&tools.join("curl"),
			br#"#!/bin/sh
printf 'download\n' >> "$COPILOT_SHIM_TEST_STATE/downloads"
printf '%s' "$PATH" > "$COPILOT_SHIM_TEST_STATE/downloader-path"
/bin/cp "$COPILOT_SHIM_TEST_INSTALLER" "$4"
"#,
		);
		let cli = root.path().join("cli");
		write_executable(
			&cli,
			br#"#!/bin/sh
printf '%s' "$PATH" > "$COPILOT_SHIM_TEST_STATE/cli-path"
printf '%s' "$PWD" > "$COPILOT_SHIM_TEST_STATE/cwd"
printf '%s' "$COPILOT_SHIM_TEST_ENV" > "$COPILOT_SHIM_TEST_STATE/environment"
printf '%s\0' "$@" > "$COPILOT_SHIM_TEST_STATE/arguments"
printf 'CLI_READY\n'
IFS= read -r input
printf '%s' "$input" > "$COPILOT_SHIM_TEST_STATE/stdin"
exit 47
"#,
		);
		let installer = root.path().join("installer.sh");
		fs::write(
			&installer,
			r#"#!/bin/bash
set -e
/bin/cp "$COPILOT_SHIM_TEST_CLI" "$PREFIX/bin/copilot"
printf '%s' "$PATH" > "$COPILOT_SHIM_TEST_STATE/installer-path"
if command -v copilot >/dev/null 2>&1; then
    printf 'Unexpected shim visible to installer\n' >&2
    exit 91
fi
printf 'Would you like to add it to %s/.profile? [y/N] ' "$HOME"
read -r answer </dev/tty
if [[ "$answer" == y ]]; then
    printf 'export PATH="%s/bin:$PATH"\n' "$PREFIX" >> "$HOME/.profile"
fi
printf '\nInstallation complete\n'
"#,
		)
		.expect("fake installer");
		let path = std::env::join_paths([&shim, &legacy, &tools]).expect("PATH");
		let environment = [
			("HOME", home.as_os_str()),
			("PREFIX", prefix.as_os_str()),
			("SHELL", OsStr::new("/bin/bash")),
			("COPILOT_SHIM_TEST_STATE", state.as_os_str()),
			("COPILOT_SHIM_TEST_ENV", OsStr::new("inherited")),
			("COPILOT_SHIM_TEST_INSTALLER", installer.as_os_str()),
			("COPILOT_SHIM_TEST_CLI", cli.as_os_str()),
		];
		let arguments: Vec<OsString> = ["--resume", "session with spaces", "", "quote'\""]
			.into_iter()
			.map(OsString::from)
			.collect();
		let mut first = PtyProcess::spawn(&arguments, &path, &working, &environment);
		first.wait_for(INSTALL_PROMPT);
		first.write(b"y\n");
		first.wait_for(b".profile? [y/N] ");
		first.write(if accept_profile { b"y\n" } else { b"n\n" });
		first.wait_for(b"CLI_READY\n");
		first.write(b"first-input\n");
		let first_status = first.wait_for_exit();

		let mut second = PtyProcess::spawn(&arguments, &path, &working, &environment);
		second.wait_for(b"CLI_READY\n");
		second.write(b"second-input\n");
		let second_status = second.wait_for_exit();
		let mut expected_arguments = Vec::new();
		for argument in &arguments {
			expected_arguments.extend_from_slice(argument.as_bytes());
			expected_arguments.push(0);
		}
		assert_eq!(
			(
				first_status.code(),
				second_status.code(),
				home.join(".profile").exists(),
				read(&state.join("downloads")),
				read(&state.join("installer-path")),
				read(&state.join("downloader-path")),
				read(&state.join("cli-path")),
				read(&state.join("arguments")),
				read(&state.join("environment")),
				read(&state.join("stdin")),
				read(&state.join("cwd")),
				count_bytes(second.transcript(), INSTALL_PROMPT),
			),
			(
				Some(47),
				Some(47),
				accept_profile,
				b"download\n".to_vec(),
				tools.as_os_str().as_bytes().to_vec(),
				path.as_bytes().to_vec(),
				path.as_bytes().to_vec(),
				expected_arguments,
				b"inherited".to_vec(),
				b"second-input".to_vec(),
				fs::canonicalize(&working)
					.expect("cwd")
					.as_os_str()
					.as_bytes()
					.to_vec(),
				0,
			)
		);
		if accept_profile {
			assert_eq!(
				fs::read_to_string(home.join(".profile")).expect("profile"),
				format!("export PATH=\"{}/bin:$PATH\"\n", prefix.display())
			);
		}
	}
}

#[cfg(target_os = "linux")]
#[test]
fn linux_pty_installer_inherits_path_and_launches_from_fallback_directory() {
	let root = tempfile::tempdir().expect("Linux installer test directory");
	let home = root.path().join("home");
	let working = root.path().join("working");
	let state = root.path().join("state");
	let usr_bin = root.path().join("usr").join("bin");
	let merged_bin = root.path().join("bin");
	let self_alias = root.path().join("self-alias");
	let legacy = root.path().join("legacy");
	let prefix = root.path().join("install prefix");
	for directory in [
		&home,
		&working,
		&state,
		&usr_bin,
		&self_alias,
		&legacy,
		&prefix.join("bin"),
	] {
		fs::create_dir_all(directory).expect("fixture directory");
	}
	std::os::unix::fs::symlink(&usr_bin, &merged_bin).expect("merged /usr directory alias");
	std::os::unix::fs::symlink(env!("CARGO_BIN_EXE_copilot"), self_alias.join("copilot"))
		.expect("running shim alias");
	fs::copy(env!("CARGO_BIN_EXE_copilot"), usr_bin.join("copilot")).expect("copied Rust shim");
	write_executable(
		&legacy.join("copilot"),
		include_bytes!("fixtures/legacy/posix-launcher.sh"),
	);
	std::os::unix::fs::symlink("/bin/bash", usr_bin.join("bash")).expect("Bash");
	write_executable(
		&usr_bin.join("cp"),
		br#"#!/bin/sh
printf 'cp\n' >> "$COPILOT_SHIM_TEST_STATE/utilities"
exec /bin/cp "$@"
"#,
	);
	write_executable(
		&usr_bin.join("curl"),
		br#"#!/bin/sh
printf 'download\n' >> "$COPILOT_SHIM_TEST_STATE/downloads"
printf '%s\0' "$PATH" >> "$COPILOT_SHIM_TEST_STATE/downloader-paths"
cp "$COPILOT_SHIM_TEST_INSTALLER" "$4"
"#,
	);
	let cli = root.path().join("cli");
	write_executable(
		&cli,
		br#"#!/bin/sh
printf 'launch\n' >> "$COPILOT_SHIM_TEST_STATE/cli-launches"
printf '%s\0' "$PATH" >> "$COPILOT_SHIM_TEST_STATE/cli-paths"
printf '%s\0' "$(pwd -P)" >> "$COPILOT_SHIM_TEST_STATE/cwds"
printf '%s\0' "$COPILOT_SHIM_TEST_ENV" >> "$COPILOT_SHIM_TEST_STATE/environments"
for argument do
	printf '%s\0' "$argument" >> "$COPILOT_SHIM_TEST_STATE/arguments"
done
printf '\n' >> "$COPILOT_SHIM_TEST_STATE/arguments"
printf 'CLI_READY\n'
IFS= read -r input || exit 91
printf '%s\0' "$input" >> "$COPILOT_SHIM_TEST_STATE/stdin"
printf 'CLI_STDOUT_EXACT\n'
printf 'CLI_STDERR_EXACT\n' >&2
exit 47
"#,
	);
	let installer = root.path().join("installer.sh");
	fs::write(
		&installer,
		r#"#!/bin/bash
set -e
printf '%s\0' "$PATH" > "$COPILOT_SHIM_TEST_STATE/installer-path"
for utility in copilot curl bash cp; do
	command -v "$utility" > "$COPILOT_SHIM_TEST_STATE/installer-$utility"
done
cp "$COPILOT_SHIM_TEST_CLI" "$PREFIX/bin/copilot"
if command -v copilot >/dev/null 2>&1; then
	printf 'Installer sees shims and skips profile update\n'
else
	printf 'Expected a shim on PATH\n' >&2
	exit 91
fi
printf 'Installation complete\n'
"#,
	)
	.expect("fake installer");
	let path = std::env::join_paths([&self_alias, &merged_bin, &usr_bin, &merged_bin, &legacy])
		.expect("PATH");
	assert!(
		!std::env::split_paths(&path).any(|entry| entry == prefix.join("bin")),
		"the fake CLI must be outside PATH"
	);
	let environment = [
		("HOME", home.as_os_str()),
		("PREFIX", prefix.as_os_str()),
		("SHELL", OsStr::new("/bin/bash")),
		("COPILOT_SHIM_TEST_STATE", state.as_os_str()),
		("COPILOT_SHIM_TEST_ENV", OsStr::new("inherited")),
		("COPILOT_SHIM_TEST_INSTALLER", installer.as_os_str()),
		("COPILOT_SHIM_TEST_CLI", cli.as_os_str()),
	];
	let arguments: Vec<OsString> = ["--resume", "session with spaces", "", "quote'\""]
		.into_iter()
		.map(OsString::from)
		.collect();
	let mut first = PtyProcess::spawn(&arguments, &path, &working, &environment);
	first.wait_for(INSTALL_PROMPT);
	first.write(b"y\n");
	first.wait_for(b"CLI_READY\n");
	first.write(b"first-input\n");
	first.wait_for(b"CLI_STDERR_EXACT\n");
	let first_status = first.wait_for_exit();

	let mut second = PtyProcess::spawn(&arguments, &path, &working, &environment);
	second.wait_for(b"CLI_READY\n");
	second.write(b"second-input\n");
	second.wait_for(b"CLI_STDERR_EXACT\n");
	let second_status = second.wait_for_exit();

	let mut expected_arguments = Vec::new();
	for argument in &arguments {
		expected_arguments.extend_from_slice(argument.as_bytes());
		expected_arguments.push(0);
	}
	expected_arguments.push(b'\n');
	let mut expected_arguments_for_both = expected_arguments.clone();
	expected_arguments_for_both.extend_from_slice(&expected_arguments);
	let mut expected_path = path.as_bytes().to_vec();
	expected_path.push(0);
	let mut expected_paths = expected_path.clone();
	expected_paths.extend_from_slice(&expected_path);
	let mut expected_cwd = fs::canonicalize(&working)
		.expect("cwd")
		.as_os_str()
		.as_bytes()
		.to_vec();
	expected_cwd.push(0);
	let mut expected_cwds = expected_cwd.clone();
	expected_cwds.extend_from_slice(&expected_cwd);
	#[derive(Debug, Eq, PartialEq)]
	struct InstallerSnapshot {
		first_status: Option<i32>,
		second_status: Option<i32>,
		cli_installed: bool,
		profile_created: bool,
		downloads: Vec<u8>,
		utility_invocations: Vec<u8>,
		installer_path: Vec<u8>,
		downloader_paths: Vec<u8>,
		installer_copilot: Vec<u8>,
		installer_curl: Vec<u8>,
		installer_bash: Vec<u8>,
		installer_cp: Vec<u8>,
		cli_launches: Vec<u8>,
		cli_paths: Vec<u8>,
		arguments: Vec<u8>,
		environments: Vec<u8>,
		stdin: Vec<u8>,
		cwds: Vec<u8>,
		first_install_prompts: usize,
		second_install_prompts: usize,
		installer_saw_shims: bool,
		installer_profile_prompt: bool,
		first_stdout: bool,
		first_stderr: bool,
		second_stdout: bool,
		second_stderr: bool,
	}
	let actual = InstallerSnapshot {
		first_status: first_status.code(),
		second_status: second_status.code(),
		cli_installed: prefix.join("bin").join("copilot").is_file(),
		profile_created: home.join(".profile").exists(),
		downloads: read(&state.join("downloads")),
		utility_invocations: read(&state.join("utilities")),
		installer_path: read(&state.join("installer-path")),
		downloader_paths: read(&state.join("downloader-paths")),
		installer_copilot: trim_newline(read(&state.join("installer-copilot"))),
		installer_curl: trim_newline(read(&state.join("installer-curl"))),
		installer_bash: trim_newline(read(&state.join("installer-bash"))),
		installer_cp: trim_newline(read(&state.join("installer-cp"))),
		cli_launches: read(&state.join("cli-launches")),
		cli_paths: read(&state.join("cli-paths")),
		arguments: read(&state.join("arguments")),
		environments: read(&state.join("environments")),
		stdin: read(&state.join("stdin")),
		cwds: read(&state.join("cwds")),
		first_install_prompts: count_bytes(first.transcript(), INSTALL_PROMPT),
		second_install_prompts: count_bytes(second.transcript(), INSTALL_PROMPT),
		installer_saw_shims: contains_bytes(
			first.transcript(),
			b"Installer sees shims and skips profile update\n",
		),
		installer_profile_prompt: contains_bytes(first.transcript(), b".profile? [y/N] "),
		first_stdout: contains_bytes(first.transcript(), b"CLI_STDOUT_EXACT\n"),
		first_stderr: contains_bytes(first.transcript(), b"CLI_STDERR_EXACT\n"),
		second_stdout: contains_bytes(second.transcript(), b"CLI_STDOUT_EXACT\n"),
		second_stderr: contains_bytes(second.transcript(), b"CLI_STDERR_EXACT\n"),
	};
	let expected = InstallerSnapshot {
		first_status: Some(47),
		second_status: Some(47),
		cli_installed: true,
		profile_created: false,
		downloads: b"download\n".to_vec(),
		utility_invocations: b"cp\ncp\n".to_vec(),
		installer_path: expected_path.clone(),
		downloader_paths: expected_path,
		installer_copilot: self_alias.join("copilot").as_os_str().as_bytes().to_vec(),
		installer_curl: merged_bin.join("curl").as_os_str().as_bytes().to_vec(),
		installer_bash: merged_bin.join("bash").as_os_str().as_bytes().to_vec(),
		installer_cp: merged_bin.join("cp").as_os_str().as_bytes().to_vec(),
		cli_launches: b"launch\nlaunch\n".to_vec(),
		cli_paths: expected_paths,
		arguments: expected_arguments_for_both,
		environments: b"inherited\0inherited\0".to_vec(),
		stdin: b"first-input\0second-input\0".to_vec(),
		cwds: expected_cwds,
		first_install_prompts: 1,
		second_install_prompts: 0,
		installer_saw_shims: true,
		installer_profile_prompt: false,
		first_stdout: true,
		first_stderr: true,
		second_stdout: true,
		second_stderr: true,
	};
	assert_eq!(
		actual,
		expected,
		"first PTY transcript:\n{}\nsecond PTY transcript:\n{}",
		String::from_utf8_lossy(first.transcript()),
		String::from_utf8_lossy(second.transcript())
	);
}

#[test]
fn unix_pty_ctrl_c_cancels_without_fallback() {
	let root = tempfile::tempdir().expect("create cancellation test directory");
	let tools = root.path().join("tools");
	let working_directory = root.path().join("working");
	let state = root.path().join("state");
	let temporary = root.path().join("temporary");
	for directory in [&tools, &working_directory, &state, &temporary] {
		fs::create_dir_all(directory).expect("create cancellation test directory");
	}
	write_executable(&tools.join("curl"), blocking_curl_script());
	write_executable(&tools.join("wget"), &marker_script("wget-started"));
	write_executable(&tools.join("bash"), &marker_script("bash-started"));

	let mut process = PtyProcess::spawn(
		&[],
		tools.as_os_str(),
		&working_directory,
		&[
			("COPILOT_SHIM_TEST_STATE", state.as_os_str()),
			("TMPDIR", temporary.as_os_str()),
		],
	);
	process.wait_for(INSTALL_PROMPT);
	process.write(b"y\n");
	process.wait_for(b"CURL_READY\n");
	process.write(&[3]);
	let status = process.wait_for_exit();

	let curl_pid = String::from_utf8(read(&state.join("curl-pid")))
		.expect("UTF-8 curl PID")
		.parse::<i32>()
		.expect("numeric curl PID");
	let temporary_script = PathBuf::from(OsString::from_vec(read(&state.join("temporary-script"))));
	assert_eq!(
		(
			status.code(),
			process_exists(curl_pid),
			temporary_script.exists(),
			state.join("curl-completed").exists(),
			state.join("wget-started").exists(),
			state.join("bash-started").exists(),
			count_bytes(process.transcript(), INSTALL_PROMPT),
		),
		(Some(130), false, false, false, false, false, 1),
		"PTY transcript:\n{}",
		String::from_utf8_lossy(process.transcript())
	);
}

#[test]
fn unix_pty_waits_for_enter_after_a_failure_only_when_vs_code_asks() {
	let root = tempfile::tempdir().expect("create wait-on-error test directory");
	let cli_path = root.path().join("cli-path");
	let working_directory = root.path().join("working");
	fs::create_dir_all(&cli_path).expect("create CLI PATH");
	fs::create_dir_all(&working_directory).expect("create working directory");
	// A copilot that can't start, like an install whose interpreter was removed.
	write_executable(
		&cli_path.join("copilot"),
		b"#!/nonexistent/copilot-interpreter\n",
	);

	let mut waiting = PtyProcess::spawn(
		&[],
		cli_path.as_os_str(),
		&working_directory,
		&[("VSCODE_COPILOT_SHIM_WAIT_ON_ERROR", OsStr::new("1"))],
	);
	waiting.wait_for(WAIT_ON_ERROR_PROMPT);
	thread::sleep(Duration::from_millis(200));
	let still_waiting = waiting
		.try_wait()
		.expect("check the waiting shim")
		.is_none();
	waiting.write(b"\n");
	let waiting_status = waiting.wait_for_exit();

	let mut quiet = PtyProcess::spawn(&[], cli_path.as_os_str(), &working_directory, &[]);
	let quiet_status = quiet.wait_for_exit();

	assert_eq!(
		(
			contains_bytes(waiting.transcript(), b"Could not start GitHub Copilot CLI"),
			still_waiting,
			waiting_status.code(),
			contains_bytes(quiet.transcript(), b"Could not start GitHub Copilot CLI"),
			contains_bytes(quiet.transcript(), WAIT_ON_ERROR_PROMPT),
			quiet_status.code(),
		),
		(true, true, Some(1), true, false, Some(1)),
		"waiting transcript:\n{}\nquiet transcript:\n{}",
		String::from_utf8_lossy(waiting.transcript()),
		String::from_utf8_lossy(quiet.transcript())
	);
}

#[cfg(target_os = "macos")]
#[test]
fn macos_pty_install_only_keeps_installer_profile_consent_and_never_launches_cli() {
	let root = tempfile::tempdir().expect("create install-only directory");
	let home = root.path().join("home");
	let tools = root.path().join("tools");
	let working = root.path().join("working");
	let prefix = root.path().join("prefix");
	let state = root.path().join("state");
	for directory in [&home, &tools, &working, &prefix.join("bin"), &state] {
		fs::create_dir_all(directory).expect("create fixture directory");
	}
	std::os::unix::fs::symlink("/bin/bash", tools.join("bash")).expect("link Bash");
	let installer = root.path().join("installer.sh");
	let cli = root.path().join("cli");
	write_executable(
		&cli,
		b"#!/bin/sh\n: > \"$COPILOT_SHIM_TEST_STATE/cli-launched\"\nexit 99\n",
	);
	fs::write(
		&installer,
		b"#!/bin/bash\n/bin/cp \"$COPILOT_SHIM_TEST_CLI\" \"$PREFIX/bin/copilot\"\nprintf 'Would you like to add it to %s/.profile? [y/N] ' \"$HOME\"\nread -r answer </dev/tty\nprintf '%s' \"$answer\" > \"$COPILOT_SHIM_TEST_STATE/profile-answer\"\n",
	)
	.expect("write installer");
	write_executable(
		&tools.join("curl"),
		b"#!/bin/sh\n/bin/cp \"$COPILOT_SHIM_TEST_INSTALLER\" \"$4\"\n",
	);
	let mut process = PtyProcess::spawn(
		&[
			OsString::from("--vscode-shim"),
			OsString::from("install"),
			OsString::from("--interactive"),
		],
		tools.as_os_str(),
		&working,
		&[
			("HOME", home.as_os_str()),
			("PREFIX", prefix.as_os_str()),
			("COPILOT_SHIM_TEST_STATE", state.as_os_str()),
			("COPILOT_SHIM_TEST_INSTALLER", installer.as_os_str()),
			("COPILOT_SHIM_TEST_CLI", cli.as_os_str()),
		],
	);
	process.wait_for(b".profile? [y/N] ");
	process.write(b"n\n");
	let status = process.wait_for_exit();

	assert_eq!(
		(
			status.code(),
			read(&state.join("profile-answer")),
			state.join("cli-launched").exists(),
			count_bytes(process.transcript(), INSTALL_PROMPT),
			trim_newline(process.transcript().to_vec()),
		),
		(
			Some(0),
			b"n".to_vec(),
			false,
			0,
			format!(
				"Would you like to add it to {}/.profile? [y/N] GitHub Copilot CLI installed successfully.\nLocation: {}/bin/copilot",
				home.display(),
				prefix.display()
			)
			.into_bytes(),
		),
		"PTY transcript:\n{}",
		String::from_utf8_lossy(process.transcript())
	);
}

#[cfg(target_os = "macos")]
#[test]
fn macos_pty_install_only_ctrl_c_stops_without_fallback() {
	let root = tempfile::tempdir().expect("create cancellation test directory");
	let tools = root.path().join("tools");
	let working = root.path().join("working");
	let state = root.path().join("state");
	let temporary = root.path().join("temporary");
	let home = root.path().join("home");
	let prefix = root.path().join("prefix");
	for directory in [&tools, &working, &state, &temporary, &home, &prefix] {
		fs::create_dir_all(directory).expect("create fixture directory");
	}
	write_executable(&tools.join("curl"), blocking_curl_script());
	write_executable(&tools.join("wget"), &marker_script("wget-started"));
	write_executable(&tools.join("bash"), &marker_script("bash-started"));
	let mut process = PtyProcess::spawn(
		&[
			OsString::from("--vscode-shim"),
			OsString::from("install"),
			OsString::from("--interactive"),
		],
		tools.as_os_str(),
		&working,
		&[
			("COPILOT_SHIM_TEST_STATE", state.as_os_str()),
			("TMPDIR", temporary.as_os_str()),
			("HOME", home.as_os_str()),
			("PREFIX", prefix.as_os_str()),
		],
	);
	process.wait_for(b"CURL_READY\n");
	process.write(&[3]);
	let status = process.wait_for_exit();

	assert_eq!(
		(
			status.code(),
			state.join("wget-started").exists(),
			state.join("bash-started").exists(),
			count_bytes(process.transcript(), INSTALL_PROMPT),
		),
		(Some(130), false, false, 0),
		"PTY transcript:\n{}",
		String::from_utf8_lossy(process.transcript())
	);
}

fn open_pty() -> io::Result<(RawFd, RawFd)> {
	let mut master = -1;
	let mut slave = -1;
	let mut window = libc::winsize {
		ws_row: 40,
		ws_col: 120,
		ws_xpixel: 0,
		ws_ypixel: 0,
	};
	if unsafe {
		libc::openpty(
			&mut master,
			&mut slave,
			ptr::null_mut(),
			ptr::null_mut(),
			// Linux takes a const pointer and macOS a mutable one; a raw mutable pointer works for both.
			ptr::addr_of_mut!(window),
		)
	} == -1
	{
		Err(io::Error::last_os_error())
	} else {
		Ok((master, slave))
	}
}

fn configure_terminal(slave: RawFd) -> io::Result<()> {
	let mut attributes = unsafe { std::mem::zeroed::<libc::termios>() };
	if unsafe { libc::tcgetattr(slave, &mut attributes) } == -1 {
		return Err(io::Error::last_os_error());
	}
	attributes.c_lflag |= libc::ICANON | libc::ISIG;
	attributes.c_lflag &= !(libc::ECHO | libc::ECHONL);
	attributes.c_oflag &= !libc::OPOST;
	if unsafe { libc::tcsetattr(slave, libc::TCSANOW, &attributes) } == -1 {
		Err(io::Error::last_os_error())
	} else {
		Ok(())
	}
}

fn set_nonblocking(file: RawFd) -> io::Result<()> {
	let flags = unsafe { libc::fcntl(file, libc::F_GETFL) };
	if flags == -1 || unsafe { libc::fcntl(file, libc::F_SETFL, flags | libc::O_NONBLOCK) } == -1 {
		Err(io::Error::last_os_error())
	} else {
		Ok(())
	}
}

fn duplicate_file(file: RawFd) -> io::Result<File> {
	let duplicate = unsafe { libc::dup(file) };
	if duplicate == -1 {
		Err(io::Error::last_os_error())
	} else {
		Ok(unsafe { File::from_raw_fd(duplicate) })
	}
}

fn run_redirected(
	arguments: &[OsString],
	path: &OsStr,
	current_directory: &Path,
	output_directory: &Path,
) -> (ExitStatus, Vec<u8>, Vec<u8>) {
	let stdout_path = output_directory.join("redirected-stdout");
	let stderr_path = output_directory.join("redirected-stderr");
	let stdout = File::create(&stdout_path).expect("create redirected stdout");
	let stderr = File::create(&stderr_path).expect("create redirected stderr");
	let mut child = Command::new(env!("CARGO_BIN_EXE_copilot"))
		.args(arguments)
		.current_dir(current_directory)
		.env("PATH", path)
		.env("PREFIX", current_directory.join("copilot-install"))
		.stdin(Stdio::null())
		.stdout(Stdio::from(stdout))
		.stderr(Stdio::from(stderr))
		.spawn()
		.expect("spawn redirected shim");
	let process = child.id() as i32;
	let (sender, receiver) = mpsc::sync_channel(1);
	let waiter = thread::spawn(move || {
		let _ = sender.send(child.wait());
	});
	let status = match receiver.recv_timeout(IO_TIMEOUT) {
		Ok(result) => result.expect("wait for redirected shim"),
		Err(error) => {
			unsafe {
				libc::kill(process, libc::SIGKILL);
			}
			let _ = waiter.join();
			panic!(
				"redirected shim timed out ({error})\nstdout:\n{}\nstderr:\n{}",
				String::from_utf8_lossy(&read(&stdout_path)),
				String::from_utf8_lossy(&read(&stderr_path))
			);
		}
	};
	waiter.join().expect("join redirected shim waiter");
	(status, read(&stdout_path), read(&stderr_path))
}

fn write_executable(path: &Path, contents: &[u8]) {
	fs::write(path, contents).expect("write executable");
	let mut permissions = fs::metadata(path)
		.expect("read executable metadata")
		.permissions();
	permissions.set_mode(0o755);
	fs::set_permissions(path, permissions).expect("make executable");
}

fn compatible_cli_script() -> &'static [u8] {
	b"#!/bin/sh\nif [ \"$1\" = \"--version\" ]; then\n\tprintf '1.0.82\\n'\n\texit 0\nfi\nif [ -z \"${COPILOT_SHIM_TEST_STATE:-}\" ]; then\n\texit 0\nfi\nprintf 'CLI_READY\\n'\nIFS= read -r input || exit 91\nprintf '%s' \"$input\" > \"$COPILOT_SHIM_TEST_STATE/stdin\"\nprintf '%s' \"$COPILOT_SHIM_TEST_ENV\" > \"$COPILOT_SHIM_TEST_STATE/environment\"\npwd -P > \"$COPILOT_SHIM_TEST_STATE/cwd\"\n: > \"$COPILOT_SHIM_TEST_STATE/arguments\"\nfor argument do\n\tprintf '%s\\0' \"$argument\" >> \"$COPILOT_SHIM_TEST_STATE/arguments\"\ndone\nprintf 'CLI_STDOUT_EXACT\\n'\nprintf 'CLI_STDERR_EXACT\\n' >&2\nexit 47\n"
}

fn blocking_curl_script() -> &'static [u8] {
	b"#!/bin/sh\ndestination=\nwhile [ \"$#\" -gt 0 ]; do\n\tif [ \"$1\" = \"-o\" ]; then\n\t\tshift\n\t\tdestination=$1\n\tfi\n\tshift\ndone\nprintf '%s' \"$$\" > \"$COPILOT_SHIM_TEST_STATE/curl-pid\"\nprintf '%s' \"$destination\" > \"$COPILOT_SHIM_TEST_STATE/temporary-script\"\nprintf 'CURL_READY\\n'\ntrap 'exit 130' INT TERM HUP\nwhile :; do\n\tIFS= read -r ignored || :\ndone\n: > \"$COPILOT_SHIM_TEST_STATE/curl-completed\"\n"
}

fn marker_script(marker: &str) -> Vec<u8> {
	format!("#!/bin/sh\n: > \"$COPILOT_SHIM_TEST_STATE/{marker}\"\nexit 1\n").into_bytes()
}

fn read(path: &Path) -> Vec<u8> {
	fs::read(path).unwrap_or_else(|error| panic!("read {}: {error}", path.display()))
}

fn trim_newline(mut bytes: Vec<u8>) -> Vec<u8> {
	while bytes
		.last()
		.is_some_and(|byte| matches!(byte, b'\r' | b'\n'))
	{
		bytes.pop();
	}
	bytes
}

fn process_exists(process: i32) -> bool {
	if unsafe { libc::kill(process, 0) } == 0 {
		return true;
	}
	io::Error::last_os_error().raw_os_error() != Some(libc::ESRCH)
}

fn contains_bytes(haystack: &[u8], needle: &[u8]) -> bool {
	haystack
		.windows(needle.len())
		.any(|window| window == needle)
}

fn count_bytes(haystack: &[u8], needle: &[u8]) -> usize {
	haystack
		.windows(needle.len())
		.filter(|window| *window == needle)
		.count()
}
