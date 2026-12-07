/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

//! Restarts a retired agent host backend when the Automation scheduler has
//! scheduled work due.
//!
//! The backend runs with `--enable-remote-auto-shutdown` and exits once it
//! has had no clients and no running turns for a while, which also stops its
//! in-process Automation scheduler. Before it retires, the scheduler publishes
//! the earliest time it has work to a credential-free text file next to its
//! `agent-host-storage.json`
//! (`<server-data-dir>/data/User/globalStorage/agent-host-next-wake`). While
//! the backend isn't running, the supervisor polls that file and, shortly
//! before the deadline, starts the backend through the normal
//! [`AgentHostManager::ensure_server_for_wake`] path, which uses the same
//! version-matched release as a client connection would. The scheduler then
//! claims and runs the work and the backend retires again on its own; this
//! module never runs Automations itself and never keeps a backend alive.
//! While its own backend starts or runs, the supervisor waits on the
//! process exit barrier instead of polling. It retains backend activity
//! through the first post-exit read so pending work can take over the idle hold.
//!
//! The file contains one ISO-8601 timestamp and is absent when no work is scheduled.
//! Both Automations and `automationsRunInBackground` must be explicitly enabled
//! in the sibling `agent-host-config.json`. Missing or disabled configuration
//! ignores even a stale deadline, without claiming wake ownership or holding idle.
//!
//! Supervisors started with `--new-instance` can share a server data
//! directory; a sibling `agent-host-next-wake.lock` lets only one of them
//! wake the backend. A shared startup lock serializes backend reservations;
//! scheduled admission skips if another backend has reserved or started,
//! as marked by a locked `agent-host-backend-*.lock` there. Dedicated client
//! starts remain independent; this does not coordinate their schedulers.
//! A supervisor
//! with `--idle-timeout` stays up past its timeout only while the file holds
//! a pending deadline whose startup retries are not exhausted.
//! Failed startups allow five retries after 5, 10, 20, 40 and
//! 60 seconds; exhaustion releases only the scheduled-work idle hold.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use tokio::sync::{mpsc, watch};

use crate::log;
use crate::tunnels::agent_host::{AgentHostManager, BackendLifetime};
use crate::tunnels::idle_timeout::IdleSleeper;
use crate::util::file_lock::{FileLock, Lock};

/// Name of the next-wake file published by the agent host's scheduler.
const NEXT_WAKE_FILE_NAME: &str = "agent-host-next-wake";

/// How long before the deadline the backend is started, so it has time to
/// start and restore its scheduler before the work is due.
const WAKE_LEAD: Duration = Duration::from_secs(60);

/// Normal polling interval; startup and filesystem work can delay the next read.
const POLL_INTERVAL: Duration = Duration::from_secs(5);

const START_RETRY_DELAYS: [Duration; 5] = [
	Duration::from_secs(5),
	Duration::from_secs(10),
	Duration::from_secs(20),
	Duration::from_secs(40),
	Duration::from_secs(60),
];

/// Returns the next-wake file for a backend whose server data directory is
/// `server_data_dir`, matching the backend's
/// `<user-data-dir>/User/globalStorage` with the default
/// `<server-data-dir>/data` user data directory.
pub fn next_wake_file(server_data_dir: &Path) -> PathBuf {
	server_data_dir
		.join("data")
		.join("User")
		.join("globalStorage")
		.join(NEXT_WAKE_FILE_NAME)
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct WakeConfiguration {
	#[serde(default)]
	automations_enabled: bool,
	#[serde(default)]
	automations_run_in_background: bool,
}

/// Reads intent only under the same persisted root opt-in used by the host.
/// An old next-wake file alone must never enable background work.
async fn read_next_wake(file: &Path) -> std::io::Result<Option<String>> {
	let contents = match tokio::fs::read(file.with_file_name("agent-host-config.json")).await {
		Ok(contents) => contents,
		Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
		Err(error) => return Err(error),
	};
	let config: WakeConfiguration = serde_json::from_slice(&contents).map_err(|_| {
		std::io::Error::new(
			std::io::ErrorKind::InvalidData,
			"Invalid agent host background Automation configuration",
		)
	})?;
	if !config.automations_enabled || !config.automations_run_in_background {
		return Ok(None);
	}
	match tokio::fs::read_to_string(file).await {
		Ok(contents) => Ok(Some(contents)),
		Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
		Err(error) => Err(error),
	}
}

/// Parses the file contents into the deadline in epoch milliseconds.
fn parse_next_wake(contents: &str) -> Option<u64> {
	contents
		.trim()
		.parse::<jiff::Timestamp>()
		.ok()?
		.as_millisecond()
		.try_into()
		.ok()
}

/// What the waiter should do next.
#[derive(Debug, Clone, PartialEq, Eq)]
enum WakeDecision {
	/// Read the file again after this long.
	Wait(Duration),
	/// Start the backend for the deadline, in epoch milliseconds.
	Wake(u64),
}

#[derive(Debug)]
struct StartupFailures {
	deadline: u64,
	count: usize,
	retry_at: Option<Instant>,
}

/// State that survives between reads of the file.
#[derive(Debug, Default)]
struct WakeState {
	/// The deadline the backend was last started for, so an overdue deadline
	/// that the backend didn't replace starts it only once.
	woken_for: Option<u64>,
	startup_failures: Option<StartupFailures>,
	/// The last invalid contents, so they are reported only once.
	invalid: Option<String>,
}

impl WakeState {
	async fn start_for_deadline<T, E>(
		&mut self,
		deadline: u64,
		started_at: u64,
		start: impl std::future::Future<Output = Result<Option<T>, E>>,
	) -> Result<Option<T>, E> {
		let result = start.await;
		match &result {
			Ok(Some(_)) => self.mark_woken(deadline, started_at),
			Ok(None) => {}
			Err(_) => self.mark_start_failed(deadline, Instant::now()),
		}
		result
	}

	fn mark_start_failed(&mut self, deadline: u64, failed_at: Instant) {
		if self
			.startup_failures
			.as_ref()
			.is_some_and(|failures| failures.deadline != deadline)
		{
			self.startup_failures = None;
		}
		let failures = self.startup_failures.get_or_insert(StartupFailures {
			deadline,
			count: 0,
			retry_at: None,
		});
		failures.retry_at = START_RETRY_DELAYS
			.get(failures.count)
			.map(|delay| failed_at + *delay);
		failures.count += 1;
	}

	fn retries_exhausted(&self, deadline: u64) -> bool {
		self.startup_failures.as_ref().is_some_and(|failures| {
			failures.deadline == deadline && failures.count > START_RETRY_DELAYS.len()
		})
	}

	fn clear_intent(&mut self) {
		// Missing or disabled intent must not replenish the same deadline's retry budget.
		self.woken_for = None;
		self.invalid = None;
	}

	/// Records a successful start using its attempt time, not its completion
	/// time. An early attempt may finish after the deadline and still need an
	/// overdue retry if the backend stops without replacing its intent.
	fn mark_woken(&mut self, deadline: u64, now_ms: u64) {
		if let Some(failures) = &mut self.startup_failures {
			if failures.deadline == deadline {
				failures.retry_at = None;
			}
		}
		if now_ms >= deadline {
			self.woken_for = Some(deadline);
		}
	}

	/// Whether the file holds a valid deadline the backend hasn't yet been
	/// started for at or after it. An idle-timeout supervisor stays up only
	/// while this is true, so a missing, invalid or already-served overdue
	/// deadline, or one with exhausted startup retries, never keeps it alive.
	fn has_pending_work(&self, contents: Option<&str>) -> bool {
		contents.and_then(parse_next_wake).is_some_and(|deadline| {
			self.woken_for != Some(deadline) && !self.retries_exhausted(deadline)
		})
	}

	fn update_pending_work(
		&self,
		contents: Option<&str>,
		pending: Option<&watch::Sender<bool>>,
		log: Option<&log::Logger>,
	) {
		if let Some(pending) = pending {
			let held = self.has_pending_work(contents);
			if pending.send_replace(held) != held {
				if let Some(log) = log {
					info!(
						log,
						"Agent host scheduled wake {} an idle timeout",
						if held { "holds" } else { "no longer holds" }
					);
				}
			}
		}
	}
}

/// Claims the right to wake the backend for `file`. Supervisors started with
/// `--new-instance` can share a server data directory, and so a next-wake
/// file; only the holder of this lock starts the backend for it, so a
/// deadline never gets more than one waker. Returns `None` if another supervisor holds it.
async fn try_acquire_observer(file: &Path) -> std::io::Result<Option<FileLock>> {
	let parent = file.parent().expect("next-wake file has a parent");
	create_wake_directory(parent).await?;
	let file = tokio::fs::OpenOptions::new()
		.read(true)
		.write(true)
		.create(true)
		.truncate(false)
		.open(parent.join(format!("{NEXT_WAKE_FILE_NAME}.lock")))
		.await?;
	match acquire_file_lock(file).await? {
		Lock::Acquired(lock) => Ok(Some(lock)),
		Lock::AlreadyLocked(_) => Ok(None),
	}
}

async fn acquire_file_lock(file: tokio::fs::File) -> std::io::Result<Lock> {
	let file = file.into_std().await;
	tokio::task::spawn_blocking(move || FileLock::acquire(file).map_err(std::io::Error::other))
		.await
		.map_err(std::io::Error::other)?
}

async fn create_wake_directory(dir: &Path) -> std::io::Result<()> {
	let mut builder = tokio::fs::DirBuilder::new();
	builder.recursive(true);
	#[cfg(unix)]
	{
		builder.mode(0o700);
	}
	builder.create(dir).await
}

/// Prefix of the markers that backends hold next to the next-wake file.
const BACKEND_MARKER_PREFIX: &str = "agent-host-backend-";
const STARTUP_LOCK_FILE_NAME: &str = "agent-host-startup.lock";

/// Held by a supervisor while its backend starts and runs, so supervisors
/// that share the server data directory can see it; see [`any_backend_running`].
/// Removes its marker when dropped.
pub struct BackendMarker {
	lock: Option<FileLock>,
	path: PathBuf,
}

impl Drop for BackendMarker {
	fn drop(&mut self) {
		drop(self.lock.take());
		let _ = std::fs::remove_file(&self.path);
	}
}

async fn acquire_startup_lock(dir: &Path) -> std::io::Result<FileLock> {
	create_wake_directory(dir).await?;
	// Keep the lock file after release so every contender locks the same inode.
	let mut file = tokio::fs::OpenOptions::new()
		.read(true)
		.write(true)
		.create(true)
		.truncate(false)
		.open(dir.join(STARTUP_LOCK_FILE_NAME))
		.await?;
	loop {
		match acquire_file_lock(file).await? {
			Lock::Acquired(lock) => return Ok(lock),
			Lock::AlreadyLocked(locked_file) => {
				file = tokio::fs::File::from_std(locked_file);
				tokio::time::sleep(Duration::from_millis(10)).await;
			}
		}
	}
}

/// Reserves a client-driven backend in `dir`, including intentional
/// `--new-instance` starts alongside an existing backend.
pub async fn mark_backend_running(dir: &Path) -> std::io::Result<BackendMarker> {
	let _startup_lock = acquire_startup_lock(dir).await?;
	create_backend_marker(dir).await
}

/// Rechecks sibling reservations under the same lock used by client startup.
/// A skipped wake has not served its deadline. The returned marker must stay
/// alive through startup and execution, after the startup lock is released.
pub async fn reserve_backend_for_wake(dir: &Path) -> std::io::Result<Option<BackendMarker>> {
	let _startup_lock = acquire_startup_lock(dir).await?;
	if any_backend_running(dir).await? {
		return Ok(None);
	}
	create_backend_marker(dir).await.map(Some)
}

async fn create_backend_marker(dir: &Path) -> std::io::Result<BackendMarker> {
	static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
	let id = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
	let path = dir.join(format!(
		"{BACKEND_MARKER_PREFIX}{}-{id}.lock",
		std::process::id()
	));
	lock_backend_marker(path).await
}

async fn lock_backend_marker(path: PathBuf) -> std::io::Result<BackendMarker> {
	// The name is unique to this call, so the only other holder can be a
	// sibling's `any_backend_running` briefly checking the new file.
	for _ in 0..5 {
		let file = tokio::fs::OpenOptions::new()
			.read(true)
			.write(true)
			.create(true)
			.truncate(false)
			.open(&path)
			.await?;
		match acquire_file_lock(file).await? {
			Lock::Acquired(lock) => {
				return Ok(BackendMarker {
					lock: Some(lock),
					path,
				})
			}
			Lock::AlreadyLocked(_) => tokio::time::sleep(Duration::from_millis(10)).await,
		}
	}
	Err(std::io::Error::new(
		std::io::ErrorKind::WouldBlock,
		"backend marker is locked",
	))
}

/// Whether any supervisor's backend, including this supervisor's, is reserved
/// or running in `dir`. Scheduled admission must not start another backend
/// while one is already reserved, even if it has not spawned yet.
/// Markers left by a supervisor that died are unlocked and so don't count;
/// they are left for their owner's process id to reuse rather than deleted
/// here, which could race with a supervisor that is just taking its lock.
async fn any_backend_running(dir: &Path) -> std::io::Result<bool> {
	let mut entries = tokio::fs::read_dir(dir).await?;
	while let Some(entry) = entries.next_entry().await? {
		let name = entry.file_name();
		let name = name.to_string_lossy();
		if !name.starts_with(BACKEND_MARKER_PREFIX) || !name.ends_with(".lock") {
			continue;
		}
		let file = match tokio::fs::OpenOptions::new()
			.read(true)
			.write(true)
			.open(entry.path())
			.await
		{
			Ok(file) => file,
			Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
			Err(error) => return Err(error),
		};
		if matches!(acquire_file_lock(file).await?, Lock::AlreadyLocked(_)) {
			return Ok(true);
		}
	}
	Ok(false)
}

/// Decides the next step from the file contents (`None` when the file is
/// missing), whether the backend is running, and the current time.
/// Never returns a zero wait, so the waiter can't busy-loop.
fn decide(
	state: &mut WakeState,
	contents: Option<&str>,
	server_running: bool,
	now_ms: u64,
	now: Instant,
	log: Option<&log::Logger>,
) -> WakeDecision {
	let Some(contents) = contents else {
		state.clear_intent();
		return WakeDecision::Wait(POLL_INTERVAL);
	};
	let Some(deadline) = parse_next_wake(contents) else {
		if state.invalid.as_deref() != Some(contents) {
			state.invalid = Some(contents.to_string());
			if let Some(log) = log {
				warning!(log, "Ignoring invalid agent host next-wake timestamp");
			}
		}
		return WakeDecision::Wait(POLL_INTERVAL);
	};
	state.invalid = None;
	if state.woken_for != Some(deadline) {
		state.woken_for = None;
	}
	if state
		.startup_failures
		.as_ref()
		.is_some_and(|failures| failures.deadline != deadline)
	{
		state.startup_failures = None;
	}
	if server_running {
		return WakeDecision::Wait(POLL_INTERVAL);
	}
	if state.woken_for == Some(deadline) || state.retries_exhausted(deadline) {
		return WakeDecision::Wait(POLL_INTERVAL);
	}
	if let Some(retry_at) = state
		.startup_failures
		.as_ref()
		.and_then(|failures| failures.retry_at)
	{
		if retry_at > now {
			return WakeDecision::Wait((retry_at - now).min(POLL_INTERVAL));
		}
	}
	let wake_at = deadline.saturating_sub(WAKE_LEAD.as_millis() as u64);
	if wake_at <= now_ms {
		return WakeDecision::Wake(deadline);
	}
	WakeDecision::Wait(Duration::from_millis(wake_at - now_ms).min(POLL_INTERVAL))
}

fn now_ms() -> u64 {
	SystemTime::now()
		.duration_since(UNIX_EPOCH)
		.map(|d| d.as_millis() as u64)
		.unwrap_or(0)
}

async fn wait_for_next_poll(
	backends: &mut mpsc::UnboundedReceiver<BackendLifetime>,
	delay: Option<Duration>,
	sleeper: &dyn IdleSleeper,
) -> Option<BackendLifetime> {
	let mut backend = if let Some(delay) = delay {
		tokio::select! {
			biased;
			backend = backends.recv() => Some(backend.expect("manager holds the backend observer")),
			_ = sleeper.sleep(delay) => None,
		}
	} else {
		match backends.try_recv() {
			Ok(backend) => Some(backend),
			Err(mpsc::error::TryRecvError::Empty) => None,
			Err(mpsc::error::TryRecvError::Disconnected) => {
				panic!("manager holds the backend observer");
			}
		}
	};
	while let Some(current) = backend.as_mut() {
		current.wait_for_exit().await;
		match backends.try_recv() {
			Ok(next) => backend = Some(next),
			Err(mpsc::error::TryRecvError::Empty) => break,
			Err(mpsc::error::TryRecvError::Disconnected) => {
				panic!("manager holds the backend observer");
			}
		}
	}
	backend
}

/// Waits for scheduled work published to `file` and starts the backend for
/// it while it isn't running. Never returns.
///
/// The caller's initial pending hold protects the first read. Later backend
/// lifetimes bridge process exit to the next read without an idle-timeout gap.
/// When `pending` is set, it is updated after every read with
/// [`WakeState::has_pending_work`], so an idle-timeout supervisor can stay up
/// for the deadline. A supervisor that can't claim the file (see
/// [`try_acquire_observer`]) neither wakes the backend nor reports pending
/// work, and retries the claim every [`POLL_INTERVAL`].
pub async fn run_wake_loop(
	log: log::Logger,
	manager: Arc<AgentHostManager>,
	file: PathBuf,
	pending: Option<watch::Sender<bool>>,
	sleeper: &dyn IdleSleeper,
) {
	let mut observer = None;
	let mut reported_unclaimed = false;
	let mut state = WakeState::default();
	let mut backends = manager.observe_backend_lifetimes().await;
	let mut delay = None;
	loop {
		let _backend = wait_for_next_poll(&mut backends, delay.take(), sleeper).await;
		delay = Some(POLL_INTERVAL);
		let contents = match read_next_wake(&file).await {
			Ok(contents) => contents,
			Err(error) => {
				warning!(
					log,
					"Failed to read agent host scheduled-wake intent: {}",
					error
				);
				observer = None;
				if let Some(pending) = &pending {
					pending.send_replace(false);
				}
				continue;
			}
		};
		if contents.is_none() {
			observer = None;
			reported_unclaimed = false;
			state.clear_intent();
			state.update_pending_work(None, pending.as_ref(), Some(&log));
			continue;
		}
		if observer.is_none() {
			observer = match try_acquire_observer(&file).await {
				Ok(observer) => observer,
				Err(error) => {
					warning!(
						log,
						"Failed to acquire agent host scheduled-wake lock: {}",
						error
					);
					if let Some(pending) = &pending {
						pending.send_replace(false);
					}
					continue;
				}
			};
			if observer.is_none() {
				if !reported_unclaimed {
					reported_unclaimed = true;
					info!(
						log,
						"Agent host scheduled wake for {} is handled by another supervisor",
						file.display()
					);
				}
				if let Some(pending) = &pending {
					pending.send_replace(false);
				}
				continue;
			}
			info!(log, "Agent host scheduled wake watching {}", file.display());
		}
		state.update_pending_work(contents.as_deref(), pending.as_ref(), Some(&log));
		let running =
			match any_backend_running(file.parent().expect("next-wake file has a parent")).await {
				Ok(running) => running || manager.is_server_running().await,
				Err(error) => {
					warning!(
						log,
						"Failed to check running agent host backends: {}",
						error
					);
					continue;
				}
			};
		let now = now_ms();
		match decide(
			&mut state,
			contents.as_deref(),
			running,
			now,
			Instant::now(),
			Some(&log),
		) {
			WakeDecision::Wait(duration) => delay = Some(duration),
			WakeDecision::Wake(deadline) => {
				info!(
					log,
					"Starting retired agent host for scheduled work due at {} (epoch ms)", deadline
				);
				match state
					.start_for_deadline(deadline, now, manager.ensure_server_for_wake())
					.await
				{
					Ok(Some(_)) => {
						info!(
							log,
							"Agent host started for scheduled work due at {} (epoch ms)", deadline
						);
					}
					Ok(None) => debug!(
						log,
						"Skipping scheduled wake because an agent host backend is already reserved or running"
					),
					Err(e) if state.retries_exhausted(deadline) => error!(
						log,
						"Agent host scheduled startup exhausted after {} failed attempts for deadline {} (epoch ms); stopping automatic attempts for this deadline and releasing its scheduled-work idle hold: {}",
						START_RETRY_DELAYS.len() + 1,
						deadline,
						e
					),
					Err(e) => warning!(log, "Failed to start agent host for scheduled work; will retry: {}", e),
				}
				state.update_pending_work(contents.as_deref(), pending.as_ref(), Some(&log));
			}
		}
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	const MINUTE: u64 = 60_000;

	#[test]
	fn reads_an_iso_timestamp_and_rejects_invalid_contents() {
		assert_eq!(
			parse_next_wake("2026-01-01T01:00:00.000Z\n"),
			Some(1_767_229_200_000)
		);
		assert_eq!(parse_next_wake("1767229200000 garbage"), None);
		assert_eq!(parse_next_wake(""), None);
	}

	fn contents(deadline: u64) -> String {
		jiff::Timestamp::from_millisecond(deadline as i64)
			.unwrap()
			.to_string()
	}

	#[test]
	fn resolves_the_file_next_to_agent_host_storage() {
		let path = next_wake_file(Path::new("server-data"));
		assert_eq!(
			path,
			Path::new("server-data")
				.join("data")
				.join("User")
				.join("globalStorage")
				.join("agent-host-next-wake")
		);
	}

	#[tokio::test]
	async fn stale_deadlines_require_explicit_background_and_automation_opt_in() {
		let dir = tempfile::tempdir().unwrap();
		let file = next_wake_file(dir.path());
		std::fs::create_dir_all(file.parent().unwrap()).unwrap();
		let config = file.with_file_name("agent-host-config.json");
		let mut results = Vec::new();
		for deadline in [MINUTE, 10 * MINUTE] {
			std::fs::write(&file, contents(deadline)).unwrap();
			for value in [
				None,
				Some("{}"),
				Some(r#"{"automationsEnabled":true}"#),
				Some(r#"{"automationsEnabled":true,"automationsRunInBackground":false}"#),
				Some(r#"{"automationsEnabled":true,"automationsRunInBackground":true}"#),
				Some(r#"{"automationsEnabled":false,"automationsRunInBackground":true}"#),
				Some(r#"{"automationsRunInBackground":true}"#),
				None,
			] {
				match value {
					Some(value) => std::fs::write(&config, value).unwrap(),
					None if config.exists() => std::fs::remove_file(&config).unwrap(),
					None => {}
				}
				let mut state = WakeState::default();
				let intent = read_next_wake(&file).await.unwrap();
				results.push((
					state.has_pending_work(intent.as_deref()),
					matches!(
						decide(
							&mut state,
							intent.as_deref(),
							false,
							9 * MINUTE,
							Instant::now(),
							None
						),
						WakeDecision::Wake(_)
					),
				));
			}
		}
		assert_eq!(
			results,
			[
				false, false, false, false, true, false, false, false, false, false, false, false,
				true, false, false, false,
			]
			.map(|enabled| (enabled, enabled))
		);
	}

	#[tokio::test]
	async fn disabling_and_removing_the_gate_releases_pending_work_and_allows_later_opt_in() {
		let dir = tempfile::tempdir().unwrap();
		let file = next_wake_file(dir.path());
		std::fs::create_dir_all(file.parent().unwrap()).unwrap();
		std::fs::write(&file, contents(MINUTE)).unwrap();
		let config = file.with_file_name("agent-host-config.json");
		let mut state = WakeState::default();
		let mut results = Vec::new();
		for enabled in [Some(true), Some(false), Some(true), None, Some(true)] {
			std::fs::write(
				&config,
				match enabled {
					Some(enabled) => format!(
						r#"{{"automationsEnabled":true,"automationsRunInBackground":{enabled}}}"#
					),
					None => r#"{"automationsEnabled":true}"#.to_owned(),
				},
			)
			.unwrap();
			let intent = read_next_wake(&file).await.unwrap();
			results.push((
				state.has_pending_work(intent.as_deref()),
				decide(
					&mut state,
					intent.as_deref(),
					false,
					2 * MINUTE,
					Instant::now(),
					None,
				),
			));
			if enabled == Some(true) {
				state.mark_woken(MINUTE, 2 * MINUTE);
			}
		}
		assert_eq!(
			results,
			[true, false, true, false, true].map(|enabled| (
				enabled,
				if enabled {
					WakeDecision::Wake(MINUTE)
				} else {
					WakeDecision::Wait(POLL_INTERVAL)
				},
			))
		);
	}

	#[tokio::test]
	async fn malformed_configuration_and_read_failures_are_reported_instead_of_enabling_wake() {
		let dir = tempfile::tempdir().unwrap();
		let file = next_wake_file(dir.path());
		std::fs::create_dir_all(file.parent().unwrap()).unwrap();
		std::fs::write(&file, contents(MINUTE)).unwrap();
		let config = file.with_file_name("agent-host-config.json");
		for value in [
			"{",
			r#"{"automationsEnabled":true,"automationsRunInBackground":"true"}"#,
		] {
			std::fs::write(&config, value).unwrap();
			assert_eq!(
				read_next_wake(&file).await.unwrap_err().kind(),
				std::io::ErrorKind::InvalidData
			);
		}
		std::fs::remove_file(&config).unwrap();
		std::fs::create_dir(&config).unwrap();
		assert!(read_next_wake(&file).await.is_err());
	}

	#[test]
	fn waits_without_work_or_while_the_backend_runs() {
		let mut state = WakeState::default();
		assert_eq!(
			decide(&mut state, None, false, 0, Instant::now(), None),
			WakeDecision::Wait(POLL_INTERVAL)
		);
		assert_eq!(
			decide(
				&mut state,
				Some(&contents(0)),
				true,
				MINUTE,
				Instant::now(),
				None
			),
			WakeDecision::Wait(POLL_INTERVAL)
		);
	}

	#[test]
	fn waits_until_shortly_before_the_deadline_then_wakes_once() {
		let mut state = WakeState::default();
		let deadline = 10 * MINUTE;
		let contents = contents(deadline);
		assert_eq!(
			decide(
				&mut state,
				Some(&contents),
				false,
				deadline - 60_001,
				Instant::now(),
				None
			),
			WakeDecision::Wait(Duration::from_millis(1))
		);
		assert_eq!(
			decide(&mut state, Some(&contents), false, 0, Instant::now(), None),
			WakeDecision::Wait(POLL_INTERVAL)
		);
		assert_eq!(
			decide(
				&mut state,
				Some(&contents),
				false,
				deadline - MINUTE,
				Instant::now(),
				None
			),
			WakeDecision::Wake(deadline)
		);
		state.mark_woken(deadline, deadline);
		assert_eq!(
			decide(
				&mut state,
				Some(&contents),
				false,
				deadline + MINUTE,
				Instant::now(),
				None
			),
			WakeDecision::Wait(POLL_INTERVAL)
		);
	}

	#[test]
	fn an_overdue_deadline_wakes_once_and_a_replacement_wakes_again() {
		let mut state = WakeState::default();
		let overdue = contents(MINUTE);
		assert_eq!(
			decide(
				&mut state,
				Some(&overdue),
				false,
				100 * MINUTE,
				Instant::now(),
				None
			),
			WakeDecision::Wake(MINUTE)
		);
		state.mark_woken(MINUTE, 100 * MINUTE);
		assert_eq!(
			decide(
				&mut state,
				Some(&overdue),
				false,
				101 * MINUTE,
				Instant::now(),
				None
			),
			WakeDecision::Wait(POLL_INTERVAL)
		);
		let replacement = contents(200 * MINUTE);
		assert_eq!(
			decide(
				&mut state,
				Some(&replacement),
				false,
				199 * MINUTE,
				Instant::now(),
				None
			),
			WakeDecision::Wake(200 * MINUTE)
		);
	}

	#[test]
	fn an_early_wake_is_retried_once_overdue_if_the_backend_stopped_without_replacing_it() {
		let mut state = WakeState::default();
		let deadline = 10 * MINUTE;
		let contents = contents(deadline);
		let early = deadline - MINUTE;
		assert_eq!(
			decide(
				&mut state,
				Some(&contents),
				false,
				early,
				Instant::now(),
				None
			),
			WakeDecision::Wake(deadline)
		);
		state.mark_woken(deadline, early);
		let overdue = deadline + MINUTE;
		assert_eq!(
			decide(
				&mut state,
				Some(&contents),
				false,
				overdue,
				Instant::now(),
				None
			),
			WakeDecision::Wake(deadline)
		);
		state.mark_woken(deadline, overdue);
		assert_eq!(
			decide(
				&mut state,
				Some(&contents),
				false,
				overdue + MINUTE,
				Instant::now(),
				None
			),
			WakeDecision::Wait(POLL_INTERVAL)
		);
		// Clearing the file forgets the suppressed deadline.
		decide(
			&mut state,
			None,
			false,
			overdue + MINUTE,
			Instant::now(),
			None,
		);
		assert_eq!(
			decide(
				&mut state,
				Some(&contents),
				false,
				overdue + 2 * MINUTE,
				Instant::now(),
				None
			),
			WakeDecision::Wake(deadline)
		);
	}

	#[test]
	fn startup_failures_back_off_from_completion_for_exactly_five_retries() {
		let mut state = WakeState::default();
		let deadline = MINUTE;
		let contents = contents(deadline);
		let mut now = Instant::now();
		let mut results = Vec::new();
		for seconds in [5, 10, 20, 40, 60] {
			let initial = decide(&mut state, Some(&contents), false, deadline, now, None);
			let completed_at = now + Duration::from_secs(17);
			state.mark_start_failed(deadline, completed_at);
			let retry_at = completed_at + Duration::from_secs(seconds);
			results.push((
				initial,
				decide(
					&mut state,
					Some(&contents),
					false,
					deadline,
					completed_at,
					None,
				),
				decide(
					&mut state,
					Some(&contents),
					false,
					deadline,
					retry_at - Duration::from_millis(1),
					None,
				),
				decide(&mut state, Some(&contents), false, deadline, retry_at, None),
				state.has_pending_work(Some(&contents)),
			));
			now = retry_at;
		}
		assert_eq!(
			results,
			[5, 10, 20, 40, 60].map(|_| (
				WakeDecision::Wake(deadline),
				WakeDecision::Wait(POLL_INTERVAL),
				WakeDecision::Wait(Duration::from_millis(1)),
				WakeDecision::Wake(deadline),
				true,
			))
		);
	}

	#[tokio::test]
	async fn a_skipped_start_preserves_pending_work_and_failure_budget() {
		let mut state = WakeState::default();
		let deadline = MINUTE;
		let now = Instant::now();
		state.mark_start_failed(deadline, now);
		let retry_at = now + Duration::from_secs(5);
		state
			.start_for_deadline(
				deadline,
				deadline,
				std::future::ready(Ok::<_, ()>(None::<()>)),
			)
			.await
			.unwrap();
		assert_eq!(
			(
				state.woken_for,
				state.has_pending_work(Some(&contents(deadline))),
				state.startup_failures.as_ref().unwrap().count,
				state.startup_failures.as_ref().unwrap().retry_at,
				decide(
					&mut state,
					Some(&contents(deadline)),
					false,
					deadline,
					retry_at,
					None,
				),
			),
			(None, true, 1, Some(retry_at), WakeDecision::Wake(deadline))
		);
	}

	#[tokio::test]
	async fn exhausted_startup_retries_release_idle_hold_without_marking_success() {
		let mut state = WakeState::default();
		let deadline = MINUTE;
		let contents = contents(deadline);
		for _ in 0..6 {
			assert!(state
				.start_for_deadline(
					deadline,
					deadline,
					std::future::ready(Err::<Option<()>, _>(()))
				)
				.await
				.is_err());
		}
		let results = [0, MINUTE, 60 * MINUTE].map(|elapsed| {
			let decision = decide(
				&mut state,
				Some(&contents),
				false,
				deadline + elapsed,
				Instant::now() + Duration::from_millis(elapsed),
				None,
			);
			(
				decision,
				state.has_pending_work(Some(&contents)),
				state.woken_for,
			)
		});
		assert_eq!(
			results,
			[0, 1, 2].map(|_| (WakeDecision::Wait(POLL_INTERVAL), false, None))
		);
	}

	#[test]
	fn missing_or_invalid_intent_does_not_restore_an_exhausted_retry_budget() {
		let mut state = WakeState::default();
		let deadline = MINUTE;
		let contents = contents(deadline);
		let now = Instant::now();
		for _ in 0..6 {
			state.mark_start_failed(deadline, now);
		}
		let results = [
			Some(contents.as_str()),
			None,
			Some("invalid"),
			Some(contents.as_str()),
		]
		.map(|intent| {
			let decision = decide(&mut state, intent, false, deadline, now, None);
			(decision, state.has_pending_work(intent), state.woken_for)
		});
		assert_eq!(
			results,
			[0, 1, 2, 3].map(|_| (WakeDecision::Wait(POLL_INTERVAL), false, None))
		);
	}

	#[test]
	fn a_new_deadline_resets_backoff_and_exhaustion_even_while_a_backend_runs() {
		let mut results = Vec::new();
		for failures in [2, 6] {
			let mut state = WakeState::default();
			let deadline = MINUTE;
			let now = Instant::now();
			for _ in 0..failures {
				state.mark_start_failed(deadline, now);
			}
			let replacement = 2 * MINUTE;
			let contents = contents(replacement);
			let running = decide(&mut state, Some(&contents), true, replacement, now, None);
			let retired = decide(&mut state, Some(&contents), false, replacement, now, None);
			state.mark_start_failed(replacement, now);
			results.push((
				running,
				retired,
				decide(
					&mut state,
					Some(&contents),
					false,
					replacement,
					now + Duration::from_millis(4999),
					None,
				),
				decide(
					&mut state,
					Some(&contents),
					false,
					replacement,
					now + Duration::from_secs(5),
					None,
				),
				state.has_pending_work(Some(&contents)),
			));
		}
		assert_eq!(
			results,
			[0, 1].map(|_| (
				WakeDecision::Wait(POLL_INTERVAL),
				WakeDecision::Wake(2 * MINUTE),
				WakeDecision::Wait(Duration::from_millis(1)),
				WakeDecision::Wake(2 * MINUTE),
				true,
			))
		);
	}

	#[tokio::test]
	async fn recovery_before_exhaustion_preserves_successful_and_early_wake_behavior() {
		let mut results = Vec::new();
		let deadline = MINUTE;
		let contents = contents(deadline);
		for started_at in [deadline - MINUTE, deadline] {
			let mut state = WakeState::default();
			let now = Instant::now();
			for _ in 0..5 {
				state.mark_start_failed(deadline, now);
			}
			state
				.start_for_deadline(
					deadline,
					started_at,
					std::future::ready(Ok::<_, ()>(Some(()))),
				)
				.await
				.unwrap();
			results.push((
				decide(&mut state, Some(&contents), false, deadline, now, None),
				state.has_pending_work(Some(&contents)),
				state.woken_for,
			));
		}
		assert_eq!(
			results,
			[
				(WakeDecision::Wake(deadline), true, None),
				(WakeDecision::Wait(POLL_INTERVAL), false, Some(deadline)),
			]
		);
	}

	#[tokio::test]
	async fn an_early_success_does_not_replenish_the_same_deadlines_failure_budget() {
		let mut state = WakeState::default();
		let deadline = MINUTE;
		let now = Instant::now();
		for _ in 0..5 {
			state.mark_start_failed(deadline, now);
		}
		state
			.start_for_deadline(deadline, 0, std::future::ready(Ok::<_, ()>(Some(()))))
			.await
			.unwrap();
		state
			.start_for_deadline(
				deadline,
				deadline,
				std::future::ready(Err::<Option<()>, _>(())),
			)
			.await
			.unwrap_err();
		let contents = contents(deadline);
		assert_eq!(
			(
				decide(&mut state, Some(&contents), false, deadline, now, None),
				state.has_pending_work(Some(&contents)),
				state.woken_for,
			),
			(WakeDecision::Wait(POLL_INTERVAL), false, None)
		);
	}

	#[tokio::test]
	async fn exhausted_retries_release_only_the_scheduled_hold_not_backend_or_client_activity() {
		use crate::tunnels::idle_timeout::{
			new_activity_channel, wait_for_idle_timeout_unless_held,
		};

		struct ImmediateSleeper;
		impl IdleSleeper for ImmediateSleeper {
			fn sleep(
				&self,
				_: Duration,
			) -> std::pin::Pin<Box<dyn std::future::Future<Output = ()> + Send>> {
				Box::pin(std::future::ready(()))
			}
		}

		let (tracker, events) = new_activity_channel();
		let (pending, hold) = watch::channel(true);
		let mut waiting = Box::pin(wait_for_idle_timeout_unless_held(
			Duration::from_secs(3600),
			events,
			hold,
			&ImmediateSleeper,
		));
		assert!(futures::poll!(&mut waiting).is_pending());
		let backend = tracker.client_connected();
		let client = tracker.client_connected();
		assert!(futures::poll!(&mut waiting).is_pending());

		let mut state = WakeState::default();
		let deadline = MINUTE;
		for _ in 0..6 {
			state
				.start_for_deadline(
					deadline,
					deadline,
					std::future::ready(Err::<Option<()>, _>(())),
				)
				.await
				.unwrap_err();
		}
		state.update_pending_work(Some(&contents(deadline)), Some(&pending), None);
		let both_active = futures::poll!(&mut waiting).is_pending();
		drop(backend);
		let client_active = futures::poll!(&mut waiting).is_pending();
		drop(client);
		waiting.await;
		assert_eq!(
			(*pending.borrow(), both_active, client_active),
			(false, true, true)
		);
	}

	#[tokio::test]
	async fn an_early_start_completing_after_due_retains_one_overdue_retry() {
		let mut state = WakeState::default();
		let started_at = now_ms();
		let deadline = started_at + 10;
		let contents = contents(deadline);
		state
			.start_for_deadline(deadline, started_at, async {
				tokio::time::sleep(Duration::from_millis(20)).await;
				Ok::<_, ()>(Some(()))
			})
			.await
			.unwrap();
		assert_eq!(
			(
				now_ms() >= deadline,
				state.has_pending_work(Some(&contents)),
				decide(
					&mut state,
					Some(&contents),
					false,
					now_ms(),
					Instant::now(),
					None
				),
			),
			(true, true, WakeDecision::Wake(deadline))
		);
		state
			.start_for_deadline(
				deadline,
				now_ms(),
				std::future::ready(Ok::<_, ()>(Some(()))),
			)
			.await
			.unwrap();
		assert_eq!(
			(
				state.has_pending_work(Some(&contents)),
				decide(
					&mut state,
					Some(&contents),
					false,
					now_ms(),
					Instant::now(),
					None
				),
			),
			(false, WakeDecision::Wait(POLL_INTERVAL))
		);
	}

	#[test]
	fn clearing_or_replacing_intent_while_running_allows_the_same_deadline_again() {
		let mut state = WakeState::default();
		let deadline = MINUTE;
		state.mark_woken(deadline, deadline);
		decide(&mut state, None, true, deadline, Instant::now(), None);
		assert_eq!(
			decide(
				&mut state,
				Some(&contents(deadline)),
				false,
				deadline,
				Instant::now(),
				None
			),
			WakeDecision::Wake(deadline)
		);
		state.mark_woken(deadline, deadline);
		decide(
			&mut state,
			Some(&contents(3 * MINUTE)),
			true,
			deadline,
			Instant::now(),
			None,
		);
		assert_eq!(
			decide(
				&mut state,
				Some(&contents(deadline)),
				false,
				deadline,
				Instant::now(),
				None
			),
			WakeDecision::Wake(deadline)
		);
	}

	#[test]
	fn invalid_contents_are_ignored() {
		let mut state = WakeState::default();
		assert_eq!(
			decide(&mut state, Some("soon"), false, 0, Instant::now(), None),
			WakeDecision::Wait(POLL_INTERVAL)
		);
		assert_eq!(state.invalid.as_deref(), Some("soon"));
	}

	#[test]
	fn only_work_not_yet_woken_for_is_pending() {
		let mut state = WakeState::default();
		let contents = contents(10 * MINUTE);
		assert!(!state.has_pending_work(None));
		assert!(!state.has_pending_work(Some("soon")));
		assert!(state.has_pending_work(Some(&contents)));
		state.mark_woken(10 * MINUTE, 11 * MINUTE);
		assert!(!state.has_pending_work(Some(&contents)));
	}

	#[tokio::test]
	async fn only_one_supervisor_observes_a_wake_file() {
		let dir = tempfile::tempdir().unwrap();
		let file = next_wake_file(dir.path());
		let first = try_acquire_observer(&file).await.unwrap();
		assert!(first.is_some());
		assert!(try_acquire_observer(&file).await.unwrap().is_none());
		drop(first);
		assert!(try_acquire_observer(&file).await.unwrap().is_some());
	}

	#[tokio::test]
	async fn a_sibling_supervisors_backend_is_seen_while_it_runs() {
		let dir = tempfile::tempdir().unwrap();
		assert!(!any_backend_running(dir.path()).await.unwrap());
		let first = mark_backend_running(dir.path()).await.unwrap();
		let second = mark_backend_running(dir.path()).await.unwrap();
		assert!(any_backend_running(dir.path()).await.unwrap());
		drop(first);
		assert!(any_backend_running(dir.path()).await.unwrap());
		drop(second);
		assert!(!any_backend_running(dir.path()).await.unwrap());
		assert_eq!(
			std::fs::read_dir(dir.path())
				.unwrap()
				.map(|entry| entry.unwrap().file_name())
				.collect::<Vec<_>>(),
			[STARTUP_LOCK_FILE_NAME]
		);
	}

	#[tokio::test]
	async fn scheduled_admission_rechecks_a_client_reservation_after_the_initial_scan() {
		let dir = tempfile::tempdir().unwrap();
		let deadline = MINUTE;
		let contents = contents(deadline);
		let mut state = WakeState::default();
		let running = any_backend_running(dir.path()).await.unwrap();
		assert_eq!(
			decide(
				&mut state,
				Some(&contents),
				running,
				deadline,
				Instant::now(),
				None
			),
			WakeDecision::Wake(deadline)
		);

		let client = mark_backend_running(dir.path()).await.unwrap();
		let skipped = state
			.start_for_deadline(deadline, deadline, reserve_backend_for_wake(dir.path()))
			.await
			.unwrap()
			.is_none();
		assert_eq!(
			(
				skipped,
				state.woken_for,
				state.has_pending_work(Some(&contents))
			),
			(true, None, true)
		);
		drop(client);
		assert!(reserve_backend_for_wake(dir.path())
			.await
			.unwrap()
			.is_some());
	}

	#[tokio::test]
	async fn both_startup_paths_wait_for_the_shared_lock_without_blocking_the_runtime() {
		let dir = tempfile::tempdir().unwrap();
		let lock = acquire_startup_lock(dir.path()).await.unwrap();
		let mut client = Box::pin(mark_backend_running(dir.path()));
		let mut wake = Box::pin(reserve_backend_for_wake(dir.path()));
		tokio::select! {
			_ = &mut client => panic!("client startup must wait for the startup lock"),
			_ = &mut wake => panic!("scheduled startup must wait for the startup lock"),
			_ = tokio::time::sleep(Duration::from_millis(50)) => {}
		}
		drop(lock);
		let (client, wake) =
			tokio::time::timeout(Duration::from_secs(5), async { tokio::join!(client, wake) })
				.await
				.unwrap();
		let markers = (client.unwrap(), wake.unwrap());
		assert!(reserve_backend_for_wake(dir.path())
			.await
			.unwrap()
			.is_none());
		drop(markers);
	}

	#[tokio::test]
	async fn startup_locks_are_independent_per_storage_directory() {
		let first = tempfile::tempdir().unwrap();
		let second = tempfile::tempdir().unwrap();
		let _lock = acquire_startup_lock(first.path()).await.unwrap();
		let marker = tokio::time::timeout(
			Duration::from_secs(5),
			reserve_backend_for_wake(second.path()),
		)
		.await
		.unwrap()
		.unwrap()
		.unwrap();
		assert!(any_backend_running(second.path()).await.unwrap());
		drop(marker);
	}

	#[tokio::test]
	async fn dedicated_startup_is_still_allowed_after_a_scheduled_reservation() {
		let dir = tempfile::tempdir().unwrap();
		let wake = reserve_backend_for_wake(dir.path()).await.unwrap().unwrap();
		let client = tokio::time::timeout(Duration::from_secs(5), mark_backend_running(dir.path()))
			.await
			.unwrap()
			.unwrap();
		drop(wake);
		assert!(reserve_backend_for_wake(dir.path())
			.await
			.unwrap()
			.is_none());
		drop(client);
		assert!(reserve_backend_for_wake(dir.path())
			.await
			.unwrap()
			.is_some());
	}

	#[tokio::test]
	async fn backend_marker_contention_yields_to_other_tasks() {
		let dir = tempfile::tempdir().unwrap();
		let path = dir.path().join(format!("{BACKEND_MARKER_PREFIX}test.lock"));
		let Lock::Acquired(lock) =
			FileLock::acquire(std::fs::File::create(&path).unwrap()).unwrap()
		else {
			panic!("new marker must be unlocked");
		};
		let (marker, ()) = tokio::join!(
			biased;
			lock_backend_marker(path),
			async {
				tokio::task::yield_now().await;
				drop(lock);
			},
		);
		drop(marker.expect("lock holder must run before marker retries are exhausted"));
	}

	#[cfg(unix)]
	#[tokio::test]
	async fn wake_markers_create_private_storage_ancestors() {
		use std::os::unix::fs::PermissionsExt;

		let dir = tempfile::tempdir().unwrap();
		for owner in ["backend", "observer"] {
			let file = next_wake_file(&dir.path().join(owner));
			let parent = file.parent().unwrap();
			if owner == "backend" {
				drop(mark_backend_running(parent).await.unwrap());
			} else {
				drop(try_acquire_observer(&file).await.unwrap());
			}
			for ancestor in parent.ancestors().take_while(|path| *path != dir.path()) {
				assert_eq!(
					std::fs::metadata(ancestor).unwrap().permissions().mode() & 0o077,
					0,
					"new storage directory must be owner-only: {}",
					ancestor.display()
				);
			}
		}
	}
}
