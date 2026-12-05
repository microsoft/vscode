/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

use std::io::{Read, Write};

use super::args::{AgentAuthCacheArgs, AgentAuthCacheOperation};
use crate::util::errors::{wrap, AnyError};

/// Private Agent Host keychain bridge. Secret values travel only through piped stdin/stdout.
pub fn agent_auth_cache(args: AgentAuthCacheArgs) -> Result<i32, AnyError> {
	if args.namespace.len() != 64 || !args.namespace.bytes().all(|c| c.is_ascii_hexdigit()) {
		return Err(wrap("invalid namespace", "authentication cache").into());
	}
	let entry = keyring::Entry::new(
		&format!("vscode-agent-host-{}", args.namespace),
		"authentication",
	)
	.map_err(|_| wrap("keychain unavailable", "authentication cache"))?;
	match args.operation {
		AgentAuthCacheOperation::Get => match entry.get_password() {
			Ok(value) => std::io::stdout()
				.write_all(value.as_bytes())
				.map_err(|_| wrap("output unavailable", "authentication cache"))?,
			Err(keyring::Error::NoEntry) => {}
			Err(_) => return Err(wrap("keychain read failed", "authentication cache").into()),
		},
		AgentAuthCacheOperation::Set => {
			let mut value = String::new();
			std::io::stdin()
				.take(65537)
				.read_to_string(&mut value)
				.map_err(|_| wrap("input unavailable", "authentication cache"))?;
			if value.is_empty() || value.len() > 65536 {
				return Err(wrap("invalid input size", "authentication cache").into());
			}
			entry
				.set_password(&value)
				.map_err(|_| wrap("keychain write failed", "authentication cache"))?;
		}
		AgentAuthCacheOperation::Delete => match entry.delete_password() {
			Ok(()) | Err(keyring::Error::NoEntry) => {}
			Err(_) => return Err(wrap("keychain delete failed", "authentication cache").into()),
		},
	}
	Ok(0)
}
