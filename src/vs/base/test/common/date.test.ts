/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { strictEqual } from 'assert';
import { fromNow, fromNowByDay, getDurationString, getExpirationTime, getRemainingTimeInSeconds, isExpired, safeIntl } from '../../common/date.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from './utils.js';
import { LANGUAGE_DEFAULT } from '../../common/platform.js';
import { runWithFakedTimers } from './virtualScheduling/index.js';

suite('Date', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('getRemainingTimeInSeconds', () => {
		strictEqual(getRemainingTimeInSeconds(undefined, 1000), undefined);
		strictEqual(getRemainingTimeInSeconds(1000, 1000), undefined);
		strictEqual(getRemainingTimeInSeconds(1001, 1000), 1);
		strictEqual(getRemainingTimeInSeconds(2001, 1000), 2);
	});

	test('getExpirationTime', () => {
		strictEqual(getExpirationTime(undefined, 1000), undefined);
		strictEqual(getExpirationTime(0, 1000), 1000);
		strictEqual(getExpirationTime(2, 1000), 3000);
	});

	test('isExpired', () => {
		strictEqual(isExpired(undefined, 1000), false);
		strictEqual(isExpired(1000, 1000), true);
		strictEqual(isExpired(1001, 1000), false);
	});

	suite('fromNow', () => {
		test('appendAgoLabel', () => {
			strictEqual(fromNow(Date.now() - 35000), '35 secs');
			strictEqual(fromNow(Date.now() - 35000, false), '35 secs');
			strictEqual(fromNow(Date.now() - 35000, true), '35 secs ago');
		});
		test('useFullTimeWords', () => {
			strictEqual(fromNow(Date.now() - 35000), '35 secs');
			strictEqual(fromNow(Date.now() - 35000, undefined, false), '35 secs');
			strictEqual(fromNow(Date.now() - 35000, undefined, true), '35 seconds');
			strictEqual(fromNow(Date.now() + 4 * 60 * 60 * 1000, false, true), 'in 4 hours');
		});
		test('disallowNow', () => {
			strictEqual(fromNow(Date.now() - 5000), 'now');
			strictEqual(fromNow(Date.now() - 5000, undefined, undefined, false), 'now');
			strictEqual(fromNow(Date.now() - 5000, undefined, undefined, true), '5 secs');
		});
		test('units roll over into the next unit', () => {
			// https://github.com/microsoft/vscode/issues/353257
			strictEqual(fromNow(Date.now() - 59 * 60 * 1000 - 45 * 1000), '1 hr');
			strictEqual(fromNow(Date.now() - 59 * 60 * 1000), '59 mins');
			strictEqual(fromNow(Date.now() - 23 * 60 * 60 * 1000 - 40 * 60 * 1000), '1 day');
			strictEqual(fromNow(Date.now() - 23 * 60 * 60 * 1000), '23 hrs');
			strictEqual(fromNow(Date.now() - 6 * 24 * 60 * 60 * 1000 - 18 * 60 * 60 * 1000), '1 wk');
			strictEqual(fromNow(Date.now() - 6 * 24 * 60 * 60 * 1000), '6 days');
			strictEqual(fromNow(Date.now() - 350 * 24 * 60 * 60 * 1000), '1 yr');
			strictEqual(fromNow(Date.now() - 340 * 24 * 60 * 60 * 1000), '11 mos');
		});
		test('exact rollover cutoffs round into the next unit', () => runWithFakedTimers({ startTime: Date.UTC(2026, 0, 1) }, async () => {
			// each unit owns the durations that round into it, so the exact rounding
			// cutoffs must not keep the previous unit's label: one second below the
			// cutoff stays with the old unit, at the cutoff the value rounds into the
			// next one (59m30s -> 1 hr, 23h30m -> 1 day, 6d12h -> 1 wk, 30d -> 1 mo,
			// 11.5 months -> 1 yr)
			strictEqual(fromNow(Date.now() - 59 * 60 * 1000 - 29 * 1000), '59 mins');
			strictEqual(fromNow(Date.now() - 59 * 60 * 1000 - 30 * 1000), '1 hr');
			strictEqual(fromNow(Date.now() - 23 * 60 * 60 * 1000 - 29 * 60 * 1000 - 59 * 1000), '23 hrs');
			strictEqual(fromNow(Date.now() - 23 * 60 * 60 * 1000 - 30 * 60 * 1000), '1 day');
			strictEqual(fromNow(Date.now() - 6 * 24 * 60 * 60 * 1000 - 11 * 60 * 60 * 1000 - 59 * 60 * 1000 - 59 * 1000), '6 days');
			strictEqual(fromNow(Date.now() - 6 * 24 * 60 * 60 * 1000 - 12 * 60 * 60 * 1000), '1 wk');
			strictEqual(fromNow(Date.now() - 29 * 24 * 60 * 60 * 1000 - 23 * 60 * 60 * 1000 - 59 * 60 * 1000 - 59 * 1000), '4 wks');
			strictEqual(fromNow(Date.now() - 30 * 24 * 60 * 60 * 1000), '1 mo');
			strictEqual(fromNow(Date.now() - 344 * 24 * 60 * 60 * 1000 - 23 * 60 * 60 * 1000 - 59 * 60 * 1000 - 59 * 1000), '11 mos');
			strictEqual(fromNow(Date.now() - 345 * 24 * 60 * 60 * 1000), '1 yr');
		}));
	});

	suite('fromNowByDay', () => {
		test('today', () => {
			const now = new Date();
			strictEqual(fromNowByDay(now), 'Today');
		});
		test('yesterday', () => {
			const yesterday = new Date();
			yesterday.setDate(yesterday.getDate() - 1);
			yesterday.setHours(12);
			strictEqual(fromNowByDay(yesterday), 'Yesterday');
		});
		test('daysAgo', () => {
			const daysAgo = new Date();
			daysAgo.setDate(daysAgo.getDate() - 5);
			daysAgo.setHours(daysAgo.getHours() - 2); // 2 hours further to avoid DST issues
			strictEqual(fromNowByDay(daysAgo, true), '5 days ago');
		});
	});

	suite('getDurationString', () => {
		test('basic', () => {
			strictEqual(getDurationString(1), '1ms');
			strictEqual(getDurationString(999), '999ms');
			strictEqual(getDurationString(1000), '1s');
			strictEqual(getDurationString(1000 * 60 - 1), '59.999s');
			strictEqual(getDurationString(1000 * 60), '1 mins');
			strictEqual(getDurationString(1000 * 60 * 60 - 1), '60 mins');
			strictEqual(getDurationString(1000 * 60 * 60), '1 hrs');
			strictEqual(getDurationString(1000 * 60 * 60 * 24 - 1), '24 hrs');
			strictEqual(getDurationString(1000 * 60 * 60 * 24), '1 days');
		});
		test('useFullTimeWords', () => {
			strictEqual(getDurationString(1, true), '1 milliseconds');
			strictEqual(getDurationString(999, true), '999 milliseconds');
			strictEqual(getDurationString(1000, true), '1 seconds');
			strictEqual(getDurationString(1000 * 60 - 1, true), '59.999 seconds');
			strictEqual(getDurationString(1000 * 60, true), '1 minutes');
			strictEqual(getDurationString(1000 * 60 * 60 - 1, true), '60 minutes');
			strictEqual(getDurationString(1000 * 60 * 60, true), '1 hours');
			strictEqual(getDurationString(1000 * 60 * 60 * 24 - 1, true), '24 hours');
			strictEqual(getDurationString(1000 * 60 * 60 * 24, true), '1 days');
		});

		suite('safeIntl', () => {
			test('Collator fallback', () => {
				const collator = safeIntl.Collator('en_IT').value;
				const comparison = collator.compare('a', 'b');
				strictEqual(comparison, -1);
			});

			test('Locale fallback', () => {
				const locale = safeIntl.Locale('en_IT').value;
				strictEqual(locale.baseName, LANGUAGE_DEFAULT);
			});
		});
	});
});
