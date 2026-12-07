/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

use std::{process::Stdio, time::Duration};

use tokio::process::Command;

#[tokio::test]
async fn auth_cache_does_not_initialize_the_cli_data_directory() {
	let directory = tempfile::tempdir().unwrap();
	let blocked = directory.path().join("not-a-directory");
	std::fs::write(&blocked, "").unwrap();
	for data_dir in [directory.path().join("unused"), blocked.join("unused")] {
		for operation in ["get", "set", "delete"] {
			let output = tokio::time::timeout(
				Duration::from_secs(30),
				Command::new(env!("CARGO_BIN_EXE_code"))
					.arg("--cli-data-dir")
					.arg(&data_dir)
					.args(["agent", "auth-cache", operation, "--namespace", "invalid"])
					.stdin(Stdio::null())
					.kill_on_drop(true)
					.output(),
			)
			.await
			.expect("cache command did not exit")
			.unwrap();
			let error = format!(
				"{}{}",
				String::from_utf8_lossy(&output.stdout),
				String::from_utf8_lossy(&output.stderr)
			);
			assert_eq!(
				(
					output.status.code(),
					error.contains("invalid namespace"),
					data_dir.exists()
				),
				(Some(1), true, false),
				"{operation}: {error}"
			);
		}
	}
}

#[cfg(target_os = "linux")]
#[tokio::test]
async fn unavailable_secret_service_does_not_panic_in_the_async_runtime() {
	let directory = tempfile::tempdir().unwrap();
	let namespace = uuid::Uuid::new_v4().simple().to_string().repeat(2);
	let output = tokio::time::timeout(
		Duration::from_secs(30),
		Command::new(env!("CARGO_BIN_EXE_code"))
			.arg("--cli-data-dir")
			.arg(directory.path())
			.args(["agent", "auth-cache", "get", "--namespace", &namespace])
			.env(
				"DBUS_SESSION_BUS_ADDRESS",
				format!(
					"unix:path={}",
					directory.path().join("missing-bus").display()
				),
			)
			.stdin(Stdio::null())
			.kill_on_drop(true)
			.output(),
	)
	.await
	.expect("cache command did not exit")
	.unwrap();
	let error = format!(
		"{}{}",
		String::from_utf8_lossy(&output.stdout),
		String::from_utf8_lossy(&output.stderr)
	);
	assert_eq!(
		(
			output.status.code(),
			error.contains("authentication cache"),
			error.contains("panicked")
		),
		(Some(1), true, false),
		"{error}"
	);
}
