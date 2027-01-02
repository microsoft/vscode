/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
use super::paths::{InstalledServer, ServerPaths};
use crate::async_pipe::get_socket_name;
use crate::constants::{
	APPLICATION_NAME, EDITOR_WEB_URL, QUALITYLESS_PRODUCT_NAME, QUALITYLESS_SERVER_NAME,
};
use crate::download_cache::DownloadCache;
use crate::log;
use crate::options::{Quality, TelemetryLevel};
use crate::state::LauncherPaths;
use crate::tunnels::paths::{get_server_folder_name, SERVER_FOLDER_NAME};
use crate::update_service::{
	unzip_downloaded_release, Platform, Release, TargetKind, UpdateService,
};
use crate::util::command::{
	capture_command_and_check_status, check_output_status, kill_tree, new_script_command,
};
use crate::util::errors::{wrap, AnyError, CodeError, ExtensionInstallFailed, WrappedError};
use crate::util::http::{self, BoxedHttp};
use crate::util::io::SilentCopyProgress;
use crate::util::machine::process_exists;
use crate::util::prereqs::skip_requirements_check;
use serde::Deserialize;
use std::fs;
use std::fs::File;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;
use tokio::fs::remove_file;
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::{Child, Command};
use tokio::sync::oneshot::Receiver;
use tokio::time::{interval, timeout};

const LISTENING_PREFIX: &str = "Extension host agent listening on ";
const WEB_UI_PREFIX: &str = "Web UI available at ";
const AGENT_HOST_BRIDGE_CONNECTION_TOKEN_ENV: &str = "VSCODE_AGENT_HOST_BRIDGE_CONNECTION_TOKEN";

#[derive(Clone, Debug, Default)]
pub struct CodeServerArgs {
	pub host: Option<String>,
	pub port: Option<u16>,
	pub socket_path: Option<String>,

	// common argument
	pub telemetry_level: Option<TelemetryLevel>,
	pub log: Option<log::Level>,
	pub accept_server_license_terms: bool,
	pub verbose: bool,
	pub server_data_dir: Option<String>,
	pub extensions_dir: Option<String>,
	// extension management
	pub install_extensions: Vec<String>,
	pub uninstall_extensions: Vec<String>,
	pub update_extensions: bool,
	pub list_extensions: bool,
	pub show_versions: bool,
	pub category: Option<String>,
	pub pre_release: bool,
	pub donot_include_pack_and_dependencies: bool,
	pub force: bool,
	pub start_server: bool,
	// connection tokens
	pub connection_token: Option<String>,
	pub connection_token_file: Option<String>,
	pub without_connection_token: bool,
	// reconnection
	pub reconnection_grace_time: Option<u32>,
	// agent-host bridge: tells a spawned VS Code server that predates
	// registry discovery where the canonical agent host is listening, so
	// it registers the `agentHostProxy` IPC channel against it instead of
	// spawning an agent host of its own. Newer servers ignore these and
	// discover the same agent host via the shared endpoint registry.
	pub agent_host_bridge_host: Option<String>,
	pub agent_host_bridge_port: Option<u16>,
	pub agent_host_bridge_connection_token: Option<String>,
}

impl CodeServerArgs {
	pub fn log_level(&self) -> log::Level {
		if self.verbose {
			log::Level::Trace
		} else {
			self.log.unwrap_or(log::Level::Info)
		}
	}

	pub fn telemetry_disabled(&self) -> bool {
		self.telemetry_level == Some(TelemetryLevel::Off)
	}

	pub fn command_arguments(&self) -> Vec<String> {
		let mut args = Vec::new();
		if let Some(i) = &self.socket_path {
			args.push(format!("--socket-path={i}"));
		} else {
			if let Some(i) = &self.host {
				args.push(format!("--host={i}"));
			}
			if let Some(i) = &self.port {
				args.push(format!("--port={i}"));
			}
		}

		if let Some(i) = &self.connection_token {
			args.push(format!("--connection-token={i}"));
		}
		if let Some(i) = &self.connection_token_file {
			args.push(format!("--connection-token-file={i}"));
		}
		if self.without_connection_token {
			args.push(String::from("--without-connection-token"));
		}
		if self.accept_server_license_terms {
			args.push(String::from("--accept-server-license-terms"));
		}
		if let Some(i) = self.telemetry_level {
			args.push(format!("--telemetry-level={i}"));
		}
		if let Some(i) = self.log {
			args.push(format!("--log={i}"));
		}
		if let Some(t) = self.reconnection_grace_time {
			args.push(format!("--reconnection-grace-time={t}"));
		}

		for extension in &self.install_extensions {
			args.push(format!("--install-extension={extension}"));
		}
		if !&self.install_extensions.is_empty() {
			if self.pre_release {
				args.push(String::from("--pre-release"));
			}
			if self.force {
				args.push(String::from("--force"));
			}
		}
		for extension in &self.uninstall_extensions {
			args.push(format!("--uninstall-extension={extension}"));
		}
		if self.update_extensions {
			args.push(String::from("--update-extensions"));
		}
		if self.list_extensions {
			args.push(String::from("--list-extensions"));
			if self.show_versions {
				args.push(String::from("--show-versions"));
			}
			if let Some(i) = &self.category {
				args.push(format!("--category={i}"));
			}
		}
		if let Some(d) = &self.server_data_dir {
			args.push(format!("--server-data-dir={d}"));
		}
		if let Some(d) = &self.extensions_dir {
			args.push(format!("--extensions-dir={d}"));
		}
		if self.start_server {
			args.push(String::from("--start-server"));
		}
		if let Some(port) = self.agent_host_bridge_port {
			args.push(format!("--agent-host-bridge-port={port}"));
			if let Some(host) = &self.agent_host_bridge_host {
				args.push(format!("--agent-host-bridge-host={host}"));
			}
		}
		args
	}

	fn apply_to_command(&self, command: &mut Command) {
		command.args(self.command_arguments());
		if self.agent_host_bridge_port.is_some() {
			if let Some(token) = &self.agent_host_bridge_connection_token {
				command.env(AGENT_HOST_BRIDGE_CONNECTION_TOKEN_ENV, token);
			}
		}
	}
}

/// Base server params that can be `resolve()`d to a `ResolvedServerParams`.
/// Doing so fetches additional information like a commit ID if previously
/// unspecified.
pub struct ServerParamsRaw {
	pub commit_id: Option<String>,
	pub quality: Quality,
	pub code_server_args: CodeServerArgs,
	pub headless: bool,
	pub platform: Platform,
}

/// Server params that can be used to start a VS Code server.
pub struct ResolvedServerParams {
	pub release: Release,
	pub code_server_args: CodeServerArgs,
}

impl ResolvedServerParams {
	fn as_installed_server(&self) -> InstalledServer {
		InstalledServer {
			commit: self.release.commit.clone(),
			quality: self.release.quality,
			headless: self.release.target == TargetKind::Server,
		}
	}
}

impl ServerParamsRaw {
	pub async fn resolve(
		self,
		log: &log::Logger,
		http: BoxedHttp,
	) -> Result<ResolvedServerParams, AnyError> {
		Ok(ResolvedServerParams {
			release: self.get_or_fetch_commit_id(log, http).await?,
			code_server_args: self.code_server_args,
		})
	}

	async fn get_or_fetch_commit_id(
		&self,
		log: &log::Logger,
		http: BoxedHttp,
	) -> Result<Release, AnyError> {
		let target = match self.headless {
			true => TargetKind::Server,
			false => TargetKind::Web,
		};

		if let Some(c) = &self.commit_id {
			return Ok(Release {
				commit: c.clone(),
				quality: self.quality,
				target,
				name: String::new(),
				platform: self.platform,
			});
		}

		UpdateService::new(log.clone(), http)
			.get_latest_commit(self.platform, target, self.quality)
			.await
	}
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
#[allow(dead_code)]
struct UpdateServerVersion {
	pub name: String,
	pub version: String,
	pub product_version: String,
	pub timestamp: i64,
}

/// Code server listening on a port address.
#[derive(Clone)]
pub struct SocketCodeServer {
	pub commit_id: String,
	pub socket: PathBuf,
	pub origin: Arc<CodeServerOrigin>,
}

/// Code server listening on a socket address.
#[derive(Clone)]
pub struct PortCodeServer {
	pub commit_id: String,
	pub port: u16,
	pub origin: Arc<CodeServerOrigin>,
}

/// A server listening on any address/location.
pub enum AnyCodeServer {
	Socket(SocketCodeServer),
	Port(PortCodeServer),
}

pub enum CodeServerOrigin {
	/// A new code server, that opens the barrier when it exits.
	New(Box<Child>),
	/// An existing code server with a PID.
	Existing(u32),
}

impl CodeServerOrigin {
	pub async fn wait_for_exit(&mut self) {
		match self {
			CodeServerOrigin::New(child) => {
				child.wait().await.ok();
			}
			CodeServerOrigin::Existing(pid) => {
				let mut interval = interval(Duration::from_secs(30));
				while process_exists(*pid) {
					interval.tick().await;
				}
			}
		}
	}

	pub async fn kill(&mut self) {
		match self {
			CodeServerOrigin::New(child) => {
				child.kill().await.ok();
			}
			CodeServerOrigin::Existing(pid) => {
				kill_tree(*pid).await.ok();
			}
		}
	}
}

/// Builds the platform-specific command used to install extensions on a running server.
fn new_extension_install_command(start_script_path: &Path, extensions: &[String]) -> Command {
	let mut command = new_script_command(start_script_path);
	command.stdin(std::process::Stdio::null()).args(
		extensions
			.iter()
			.map(|extension| get_extensions_flag(extension)),
	);
	command
}

/// Ensures the given list of extensions are installed on the running server.
async fn do_extension_install_on_running_server(
	start_script_path: &Path,
	extensions: &[String],
	log: &log::Logger,
) -> Result<(), AnyError> {
	if extensions.is_empty() {
		return Ok(());
	}

	debug!(log, "Installing extensions...");
	let command_label = format!(
		"{} {}",
		start_script_path.display(),
		extensions
			.iter()
			.map(|s| get_extensions_flag(s))
			.collect::<Vec<String>>()
			.join(" ")
	);

	let result = new_extension_install_command(start_script_path, extensions)
		.output()
		.await
		.map_err(|e| CodeError::CommandFailed {
			command: command_label,
			code: -1,
			output: e.to_string(),
		})?;
	if !result.status.success() {
		Err(AnyError::from(ExtensionInstallFailed(
			String::from_utf8_lossy(&result.stderr).to_string(),
		)))
	} else {
		Ok(())
	}
}

pub struct ServerBuilder<'a> {
	logger: &'a log::Logger,
	server_params: &'a ResolvedServerParams,
	launcher_paths: &'a LauncherPaths,
	server_paths: ServerPaths,
	http: BoxedHttp,
}

/// Ensures the given path has execute permissions on Unix.
/// This is a self-healing measure for cases where the binary was extracted
/// without execute permissions or where permissions were lost (e.g. on
/// network filesystems or after interrupted downloads).
#[cfg(unix)]
fn ensure_executable(path: &std::path::Path) -> Result<(), std::io::Error> {
	use std::os::unix::fs::PermissionsExt;

	let metadata = std::fs::metadata(path)?;
	let mut permissions = metadata.permissions();
	if permissions.mode() & 0o111 == 0 {
		permissions.set_mode(permissions.mode() | 0o111);
		std::fs::set_permissions(path, permissions)?;
	}
	Ok(())
}

#[cfg(not(unix))]
fn ensure_executable(_path: &std::path::Path) -> Result<(), std::io::Error> {
	Ok(())
}

impl<'a> ServerBuilder<'a> {
	pub fn new(
		logger: &'a log::Logger,
		server_params: &'a ResolvedServerParams,
		launcher_paths: &'a LauncherPaths,
		http: BoxedHttp,
	) -> Self {
		Self {
			logger,
			server_params,
			launcher_paths,
			server_paths: server_params
				.as_installed_server()
				.server_paths(launcher_paths),
			http,
		}
	}

	/// Gets any already-running server from this directory.
	pub async fn get_running(&self) -> Result<Option<AnyCodeServer>, AnyError> {
		info!(
			self.logger,
			"Checking {} and {} for a running server...",
			self.server_paths.logfile.display(),
			self.server_paths.pidfile.display()
		);

		let pid = match self.server_paths.get_running_pid() {
			Some(pid) => pid,
			None => return Ok(None),
		};
		info!(self.logger, "Found running server (pid={})", pid);
		if !Path::new(&self.server_paths.logfile).exists() {
			warning!(self.logger, "{} Server is running but its logfile is missing. Don't delete the {} Server manually, run the command '{} prune'.", QUALITYLESS_PRODUCT_NAME, QUALITYLESS_PRODUCT_NAME, APPLICATION_NAME);
			return Ok(None);
		}

		do_extension_install_on_running_server(
			&self.server_paths.executable,
			&self.server_params.code_server_args.install_extensions,
			self.logger,
		)
		.await?;

		let origin = Arc::new(CodeServerOrigin::Existing(pid));
		let contents = fs::read_to_string(&self.server_paths.logfile)
			.expect("Something went wrong reading log file");

		if let Some(port) = parse_port_from(&contents) {
			Ok(Some(AnyCodeServer::Port(PortCodeServer {
				commit_id: self.server_params.release.commit.to_owned(),
				port,
				origin,
			})))
		} else if let Some(socket) = parse_socket_from(&contents) {
			Ok(Some(AnyCodeServer::Socket(SocketCodeServer {
				commit_id: self.server_params.release.commit.to_owned(),
				socket,
				origin,
			})))
		} else {
			Ok(None)
		}
	}

	/// Removes a cached server.
	pub async fn evict(&self) -> Result<(), WrappedError> {
		let name = get_server_folder_name(
			self.server_params.release.quality,
			&self.server_params.release.commit,
		);

		self.launcher_paths.server_cache.delete(&name)
	}

	/// Ensures the server is set up in the configured directory.
	pub async fn setup(&self) -> Result<(), AnyError> {
		debug!(
			self.logger,
			"Installing and setting up {}...", QUALITYLESS_SERVER_NAME
		);

		let update_service = UpdateService::new(self.logger.clone(), self.http.clone());
		let name = get_server_folder_name(
			self.server_params.release.quality,
			&self.server_params.release.commit,
		);

		let result = self
			.launcher_paths
			.server_cache
			.create(name, |target_dir| async move {
				let tmpdir =
					tempfile::tempdir().map_err(|e| wrap(e, "error creating temp download dir"))?;

				let response = update_service
					.get_download_stream(&self.server_params.release)
					.await?;
				let archive_path = tmpdir.path().join(response.url_path_basename().unwrap());

				info!(
					self.logger,
					"Downloading {} server -> {}",
					QUALITYLESS_PRODUCT_NAME,
					archive_path.display()
				);

				http::download_into_file(
					&archive_path,
					self.logger.get_download_logger("server download progress:"),
					response,
				)
				.await?;

				let server_dir = target_dir.join(SERVER_FOLDER_NAME);
				unzip_downloaded_release(
					&archive_path,
					&server_dir,
					self.logger.get_download_logger("server inflate progress:"),
				)?;

				if !skip_requirements_check().await {
					let output = capture_command_and_check_status(
						server_dir
							.join("bin")
							.join(self.server_params.release.quality.server_entrypoint()),
						&["--version"],
					)
					.await
					.map_err(|e| wrap(e, "error checking server integrity"))?;

					trace!(
						self.logger,
						"Server integrity verified, version: {}",
						String::from_utf8_lossy(&output.stdout).replace('\n', " / ")
					);
				} else {
					info!(self.logger, "Skipping server integrity check");
				}

				Ok(())
			})
			.await;

		if let Err(e) = result {
			error!(self.logger, "Error installing server: {}", e);
			return Err(e);
		}

		debug!(self.logger, "Server setup complete");

		Ok(())
	}

	pub async fn listen_on_port(&self, port: u16) -> Result<PortCodeServer, AnyError> {
		let mut cmd = self.get_base_command();
		cmd.arg("--start-server")
			.arg("--enable-remote-auto-shutdown")
			.arg(format!("--port={port}"));

		let child = self.spawn_server_process(cmd).await?;
		let log_file = self.get_logfile()?;
		let plog = self.logger.prefixed(&log::new_code_server_prefix());

		let (mut origin, listen_rx) =
			monitor_server::<PortMatcher, u16>(child, Some(log_file), plog, false);

		let port = match timeout(Duration::from_secs(8), listen_rx).await {
			Err(_) => {
				origin.kill().await;
				return Err(CodeError::ServerOriginTimeout.into());
			}
			Ok(Err(s)) => {
				origin.kill().await;
				return Err(CodeError::ServerUnexpectedExit(format!("{s}")).into());
			}
			Ok(Ok(p)) => p,
		};

		info!(self.logger, "Server started");

		Ok(PortCodeServer {
			commit_id: self.server_params.release.commit.to_owned(),
			port,
			origin: Arc::new(origin),
		})
	}

	/// Runs the command that just installs extensions and exits.
	pub async fn install_extensions(&self) -> Result<(), AnyError> {
		// cmd already has --install-extensions from base
		let mut cmd = self.get_base_command();
		let cmd_str = || {
			self.server_params
				.code_server_args
				.command_arguments()
				.join(" ")
		};

		let r = cmd.output().await.map_err(|e| CodeError::CommandFailed {
			command: cmd_str(),
			code: -1,
			output: e.to_string(),
		})?;

		check_output_status(r, cmd_str)?;

		Ok(())
	}

	/// Runs one certificate operation without a server listener or persistent supervisor.
	pub async fn run_agent_certificate(&self, operation: &str) -> Result<i32, AnyError> {
		let mut cmd = self.get_base_command();
		cmd.arg("--agent-host-ca").arg(operation);
		if matches!(operation, "trust" | "remove") {
			cmd.arg("--agent-host-ca-confirm");
		}
		cmd.stdin(std::process::Stdio::inherit());
		cmd.kill_on_drop(true);
		let child = cmd
			.spawn()
			.map_err(|e| wrap(e, "Failed to run certificate command"))?;
		wait_for_certificate_command(child, tokio::signal::ctrl_c()).await
	}

	pub async fn listen_on_default_socket(&self) -> Result<SocketCodeServer, AnyError> {
		let requested_file = get_socket_name();
		self.listen_on_socket(&requested_file).await
	}

	pub async fn listen_on_socket(&self, socket: &Path) -> Result<SocketCodeServer, AnyError> {
		self._listen_on_socket(socket).await
	}

	async fn _listen_on_socket(&self, socket: &Path) -> Result<SocketCodeServer, AnyError> {
		remove_file(&socket).await.ok(); // ignore any error if it doesn't exist

		let mut cmd = self.get_base_command();
		cmd.arg("--start-server")
			.arg("--enable-remote-auto-shutdown")
			.arg(format!("--socket-path={}", socket.display()));

		let child = self.spawn_server_process(cmd).await?;
		let log_file = self.get_logfile()?;
		let plog = self.logger.prefixed(&log::new_code_server_prefix());

		let (mut origin, listen_rx) =
			monitor_server::<SocketMatcher, PathBuf>(child, Some(log_file), plog, false);

		let socket = match timeout(Duration::from_secs(30), listen_rx).await {
			Err(_) => {
				origin.kill().await;
				return Err(CodeError::ServerOriginTimeout.into());
			}
			Ok(Err(s)) => {
				origin.kill().await;
				return Err(CodeError::ServerUnexpectedExit(format!("{s}")).into());
			}
			Ok(Ok(socket)) => socket,
		};

		info!(self.logger, "Server started");

		Ok(SocketCodeServer {
			commit_id: self.server_params.release.commit.to_owned(),
			socket,
			origin: Arc::new(origin),
		})
	}

	async fn spawn_server_process(&self, mut cmd: Command) -> Result<Child, AnyError> {
		info!(self.logger, "Starting server...");

		debug!(
			self.logger,
			"Starting server process: {:?}",
			cmd.as_std().get_program()
		);

		// On Windows spawning a code-server binary will run cmd.exe /c C:\path\to\code-server.cmd...
		// This spawns a cmd.exe window for the user, which if they close will kill the code-server process
		// and disconnect the tunnel. To prevent this, pass the CREATE_NO_WINDOW flag to the Command
		// only on Windows.
		// Original issue: https://github.com/microsoft/vscode/issues/184058
		// Partial fix: https://github.com/microsoft/vscode/pull/184621
		#[cfg(target_os = "windows")]
		let cmd = cmd.creation_flags(
			winapi::um::winbase::CREATE_NO_WINDOW
				| winapi::um::winbase::CREATE_NEW_PROCESS_GROUP
				| if get_should_use_breakaway_from_job().await {
					winapi::um::winbase::CREATE_BREAKAWAY_FROM_JOB
				} else {
					Default::default()
				},
		);

		// Self-heal: if the server binary lost execute permissions (e.g. on a
		// network filesystem or after a partial extraction), try to restore them
		// before attempting to spawn. If this fails, report it clearly so that
		// the UI does not treat it as generic "corruption" and loop re-downloading.
		if let Err(e) = ensure_executable(&self.server_paths.executable) {
			return Err(CodeError::ServerNotExecutable(format!(
				"{} is not executable and permissions could not be restored: {}",
				self.server_paths.executable.display(),
				e
			))
			.into());
		}

		let child = cmd
			.stderr(std::process::Stdio::piped())
			.stdout(std::process::Stdio::piped())
			.spawn()
			.map_err(|e| CodeError::ServerUnexpectedExit(format!("{e}")))?;

		self.server_paths
			.write_pid(child.id().expect("expected server to have pid"))?;

		Ok(child)
	}

	fn get_logfile(&self) -> Result<File, WrappedError> {
		File::create(&self.server_paths.logfile).map_err(|e| {
			wrap(
				e,
				format!(
					"error creating log file {}",
					self.server_paths.logfile.display()
				),
			)
		})
	}

	fn get_base_command(&self) -> Command {
		let mut cmd = new_script_command(&self.server_paths.executable);
		cmd.stdin(std::process::Stdio::null());
		self.server_params
			.code_server_args
			.apply_to_command(&mut cmd);
		cmd
	}
}

async fn wait_for_certificate_command(
	mut child: Child,
	interrupt: impl std::future::Future<Output = std::io::Result<()>>,
) -> Result<i32, AnyError> {
	tokio::select! {
		status = child.wait() => {
			Ok(status.map_err(|e| wrap(e, "Failed to wait for certificate command"))?.code().unwrap_or(1))
		}
		signal = interrupt => {
			if let Some(pid) = child.id() {
				#[cfg(windows)]
				capture_command_and_check_status("taskkill", &["/f", "/t", "/pid", &pid.to_string()]).await?;
				#[cfg(not(windows))]
				kill_tree(pid).await?;
			}
			timeout(Duration::from_secs(10), child.wait())
				.await
				.map_err(|e| wrap(e, "Timed out stopping certificate command"))?
				.map_err(|e| wrap(e, "Failed to stop certificate command"))?;
			signal.map_err(|e| wrap(e, "Failed to listen for certificate command interruption"))?;
			Err(wrap(
				"Interrupted",
				"Certificate command interrupted. OS trust may have changed. Check certificate status before retrying.",
			).into())
		}
	}
}

fn monitor_server<M, R>(
	mut child: Child,
	log_file: Option<File>,
	plog: log::Logger,
	write_directly: bool,
) -> (CodeServerOrigin, Receiver<R>)
where
	M: ServerOutputMatcher<R>,
	R: 'static + Send + std::fmt::Debug,
{
	let stdout = child
		.stdout
		.take()
		.expect("child did not have a handle to stdout");

	let stderr = child
		.stderr
		.take()
		.expect("child did not have a handle to stdout");

	let (listen_tx, listen_rx) = tokio::sync::oneshot::channel();

	// Handle stderr and stdout in a separate task. Initially scan lines looking
	// for the listening port. Afterwards, just scan and write out to the file.
	tokio::spawn(async move {
		let mut stdout_reader = BufReader::new(stdout).lines();
		let mut stderr_reader = BufReader::new(stderr).lines();
		let write_line = |line: &str| -> std::io::Result<()> {
			if let Some(mut f) = log_file.as_ref() {
				f.write_all(line.as_bytes())?;
				f.write_all(b"\n")?;
			}
			if write_directly {
				println!("{line}");
			} else {
				trace!(plog, line);
			}
			Ok(())
		};

		loop {
			let line = tokio::select! {
				l = stderr_reader.next_line() => l,
				l = stdout_reader.next_line() => l,
			};

			match line {
				Err(e) => {
					trace!(plog, "error reading from stdout/stderr: {}", e);
					return;
				}
				Ok(None) => break,
				Ok(Some(l)) => {
					write_line(&l).ok();

					if let Some(listen_on) = M::match_line(&l) {
						trace!(plog, "parsed location: {:?}", listen_on);
						listen_tx.send(listen_on).ok();
						break;
					}
				}
			}
		}

		loop {
			let line = tokio::select! {
				l = stderr_reader.next_line() => l,
				l = stdout_reader.next_line() => l,
			};

			match line {
				Err(e) => {
					trace!(plog, "error reading from stdout/stderr: {}", e);
					break;
				}
				Ok(None) => break,
				Ok(Some(l)) => {
					write_line(&l).ok();
				}
			}
		}
	});

	let origin = CodeServerOrigin::New(Box::new(child));
	(origin, listen_rx)
}

fn get_extensions_flag(extension_id: &str) -> String {
	format!("--install-extension={extension_id}")
}

/// A type that can be used to scan stdout from the VS Code server. Returns
/// some other type that, in turn, is returned from starting the server.
pub trait ServerOutputMatcher<R>
where
	R: Send,
{
	fn match_line(line: &str) -> Option<R>;
}

/// Parses a line like "Extension host agent listening on /tmp/foo.sock"
struct SocketMatcher();

impl ServerOutputMatcher<PathBuf> for SocketMatcher {
	fn match_line(line: &str) -> Option<PathBuf> {
		parse_socket_from(line)
	}
}

/// Parses a line like "Extension host agent listening on 9000"
pub struct PortMatcher();

impl ServerOutputMatcher<u16> for PortMatcher {
	fn match_line(line: &str) -> Option<u16> {
		parse_port_from(line)
	}
}

/// Parses a line like "Web UI available at http://localhost:9000/?tkn=..."
pub struct WebUiMatcher();

impl ServerOutputMatcher<reqwest::Url> for WebUiMatcher {
	fn match_line(line: &str) -> Option<reqwest::Url> {
		server_output_value(line, WEB_UI_PREFIX).and_then(|uri| reqwest::Url::parse(uri).ok())
	}
}

/// Does not do any parsing and just immediately returns an empty result.
pub struct NoOpMatcher();

impl ServerOutputMatcher<()> for NoOpMatcher {
	fn match_line(_: &str) -> Option<()> {
		Some(())
	}
}

fn parse_socket_from(text: &str) -> Option<PathBuf> {
	server_output_value(text, LISTENING_PREFIX).map(PathBuf::from)
}

fn parse_port_from(text: &str) -> Option<u16> {
	server_output_value(text, LISTENING_PREFIX).and_then(|port| port.parse::<u16>().ok())
}

fn server_output_value<'a>(text: &'a str, prefix: &str) -> Option<&'a str> {
	text.match_indices(prefix).find_map(|(index, _)| {
		text[index + prefix.len()..]
			.split('\n')
			.next()
			.filter(|value| !value.is_empty())
	})
}

pub fn get_tunnel_web_url(tunnel_name: &str) -> Option<url::Url> {
	let home_dir = dirs::home_dir().unwrap_or_else(|| PathBuf::from(""));
	let current_dir = std::env::current_dir().unwrap_or_else(|_| PathBuf::from(""));

	let dir = if home_dir == current_dir {
		PathBuf::from("")
	} else {
		current_dir
	};

	let base_web_url = EDITOR_WEB_URL?;

	let mut addr = url::Url::parse(base_web_url).unwrap();
	{
		let mut ps = addr.path_segments_mut().unwrap();
		ps.push("tunnel");
		ps.push(tunnel_name);
		for segment in &dir {
			let as_str = segment.to_string_lossy();
			if !(as_str.len() == 1 && as_str.starts_with(std::path::MAIN_SEPARATOR)) {
				ps.push(as_str.as_ref());
			}
		}
	}

	Some(addr)
}

/// Prints the tunnel's ready banner, respecting older singletons without editor access.
pub fn print_listening(log: &log::Logger, tunnel_name: &str, show_editor_link: bool) {
	use crate::commands::output;
	use console::style;

	debug!(
		log,
		"{} is listening for incoming connections", QUALITYLESS_SERVER_NAME
	);

	let addr = match get_tunnel_web_url(tunnel_name) {
		Some(addr) => addr,
		None => return,
	};

	let arrow = style(output::banner_marker()).green().bold();
	let product = QUALITYLESS_PRODUCT_NAME;
	let version = crate::constants::VSCODE_CLI_VERSION.unwrap_or("dev");

	println!();
	println!(
		"  {} {}",
		style(format!("{product} Tunnel")).cyan().bold(),
		style(format!("v{version}")).dim(),
	);
	println!();
	output::print_banner_line("Tunnel", tunnel_name);
	if show_editor_link {
		println!(
			"  {}  {}  {}",
			arrow,
			style("Open:").bold(),
			style(&addr).cyan(),
		);
	}
	output::print_banner_footer();
}

pub async fn download_cli_into_cache(
	cache: &DownloadCache,
	release: &Release,
	update_service: &UpdateService,
) -> Result<PathBuf, AnyError> {
	let cache_name = format!(
		"{}-{}-{}",
		release.quality, release.commit, release.platform
	);
	let cli_dir = cache
		.create(&cache_name, |target_dir| async move {
			let tmpdir =
				tempfile::tempdir().map_err(|e| wrap(e, "error creating temp download dir"))?;
			let response = update_service.get_download_stream(release).await?;

			let name = response.url_path_basename().unwrap();
			let archive_path = tmpdir.path().join(name);
			http::download_into_file(&archive_path, SilentCopyProgress(), response).await?;
			unzip_downloaded_release(&archive_path, &target_dir, SilentCopyProgress())?;
			Ok(())
		})
		.await?;

	let cli = std::fs::read_dir(cli_dir)
		.map_err(|_| CodeError::CorruptDownload("could not read cli folder contents"))?
		.next();

	match cli {
		Some(Ok(cli)) => Ok(cli.path()),
		_ => {
			let _ = cache.delete(&cache_name);
			Err(CodeError::CorruptDownload("cli directory is empty").into())
		}
	}
}

#[cfg(target_os = "windows")]
async fn get_should_use_breakaway_from_job() -> bool {
	let mut cmd = Command::new("cmd");
	cmd.creation_flags(
		winapi::um::winbase::CREATE_NO_WINDOW | winapi::um::winbase::CREATE_BREAKAWAY_FROM_JOB,
	);

	cmd.args(["/C", "echo ok"]).output().await.is_ok()
}

#[cfg(test)]
mod tests {
	use super::*;
	use regex::Regex;
	use std::ffi::OsString;

	#[test]
	fn extension_install_command_uses_platform_script_runner() {
		let script = Path::new("path with spaces/code-server.cmd");
		let extensions = vec![
			"publisher.first".to_string(),
			"publisher.second".to_string(),
		];
		let command = new_extension_install_command(script, &extensions);
		let command = command.as_std();
		let args = command
			.get_args()
			.map(OsString::from)
			.collect::<Vec<OsString>>();

		#[cfg(windows)]
		{
			assert_eq!(command.get_program(), "cmd");
			assert_eq!(
				args,
				vec![
					OsString::from("/Q"),
					OsString::from("/C"),
					script.as_os_str().to_owned(),
					OsString::from("--install-extension=publisher.first"),
					OsString::from("--install-extension=publisher.second"),
				]
			);
		}

		#[cfg(not(windows))]
		{
			assert_eq!(command.get_program(), script.as_os_str());
			assert_eq!(
				args,
				vec![
					OsString::from("--install-extension=publisher.first"),
					OsString::from("--install-extension=publisher.second"),
				]
			);
		}
	}

	#[test]
	fn server_output_matches_legacy_regex() {
		for (prefix, pattern) in [
			(LISTENING_PREFIX, r"Extension host agent listening on (.+)"),
			(WEB_UI_PREFIX, r"Web UI available at (.+)"),
		] {
			let regex = Regex::new(pattern).unwrap();
			for leading in [
				String::new(),
				"prefix ".to_owned(),
				format!("{prefix}\n"),
				format!("{prefix}first\n"),
			] {
				for value in [
					"",
					"1234",
					"+1234",
					"/tmp/用户.sock",
					"\r",
					"🦀\0\u{2028}",
					"\n",
					" \t",
				] {
					for trailing in [
						String::new(),
						"\nignored".to_owned(),
						format!("\n{prefix}next"),
						format!("{prefix}repeat"),
					] {
						let text = format!("{leading}{prefix}{value}{trailing}");
						let expected = regex
							.captures(&text)
							.and_then(|captures| captures.get(1))
							.map(|value| value.as_str());
						assert_eq!(server_output_value(&text, prefix), expected, "{text:?}");
					}
				}
			}
		}
	}

	#[test]
	fn test_regex_server_output_matching() {
		for (line, expected) in [
			(
				"prefix Extension host agent listening on 1234\n",
				Some(1234),
			),
			(
				"Extension host agent listening on \nExtension host agent listening on 5678",
				Some(5678),
			),
			("Extension host agent listening on ", None),
			("Extension host agent listening on 1234\r", None),
		] {
			assert_eq!(parse_port_from(line), expected, "{line:?}");
		}
		assert_eq!(
			parse_socket_from("prefix Extension host agent listening on /tmp/用户.sock\nrest"),
			Some(PathBuf::from("/tmp/用户.sock")),
		);
	}

	#[test]
	fn test_regex_web_output_matching() {
		for (line, expected) in [
			(
				"Web UI available at https://localhost/λ\nrest",
				Some("https://localhost/%CE%BB"),
			),
			(
				"Web UI available at \nWeb UI available at http://localhost:9000/",
				Some("http://localhost:9000/"),
			),
			("Web UI available at ", None),
			(
				"Web UI available at invalid\nWeb UI available at http://localhost/",
				None,
			),
		] {
			assert_eq!(
				WebUiMatcher::match_line(line)
					.as_ref()
					.map(|uri| uri.as_str()),
				expected,
				"{line:?}"
			);
		}
	}

	#[tokio::test]
	async fn agent_certificate_command_preserves_exit_code() {
		let mut cmd =
			crate::util::command::new_tokio_command(if cfg!(windows) { "cmd" } else { "sh" });
		cmd.args(if cfg!(windows) {
			["/c", "exit /b 3"]
		} else {
			["-c", "exit 3"]
		});
		cmd.kill_on_drop(true);
		let result =
			wait_for_certificate_command(cmd.spawn().unwrap(), std::future::pending()).await;
		assert_eq!(result.unwrap(), 3);
	}

	#[tokio::test]
	async fn agent_certificate_command_stops_on_interruption() {
		let mut cmd =
			crate::util::command::new_tokio_command(if cfg!(windows) { "cmd" } else { "sh" });
		cmd.args(if cfg!(windows) {
			["/c", "ping -n 60 127.0.0.1 >nul"]
		} else {
			["-c", "sleep 60"]
		});
		cmd.kill_on_drop(true);
		let child = cmd.spawn().unwrap();
		let pid = child.id().unwrap();
		let result = wait_for_certificate_command(child, async {
			tokio::time::sleep(Duration::from_millis(200)).await;
			Ok(())
		})
		.await;
		let error = result.unwrap_err();
		assert!(
			error
				.to_string()
				.contains("Certificate command interrupted"),
			"{error}"
		);
		assert!(!process_exists(pid));
	}

	#[test]
	fn agent_host_bridge_connection_token_is_only_in_command_environment() {
		let args = CodeServerArgs {
			agent_host_bridge_host: Some("127.0.0.1".to_string()),
			agent_host_bridge_port: Some(9000),
			agent_host_bridge_connection_token: Some("secret-token".to_string()),
			..Default::default()
		};
		let mut command = Command::new("code-server");
		args.apply_to_command(&mut command);
		let command = command.as_std();

		assert_eq!(
			(
				command
					.get_args()
					.map(|argument| argument.to_string_lossy().into_owned())
					.collect::<Vec<_>>(),
				command
					.get_envs()
					.map(|(name, value)| (
						name.to_string_lossy().into_owned(),
						value.map(|value| value.to_string_lossy().into_owned())
					))
					.collect::<Vec<_>>(),
			),
			(
				vec![
					"--agent-host-bridge-port=9000".to_string(),
					"--agent-host-bridge-host=127.0.0.1".to_string(),
				],
				vec![(
					AGENT_HOST_BRIDGE_CONNECTION_TOKEN_ENV.to_string(),
					Some("secret-token".to_string()),
				)],
			)
		);
	}
}
