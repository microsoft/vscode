/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IntervalTimer } from '../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { Disposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { unwrappedRandom } from './unwrappedCelebration.js';
import { IMixtapeRow, IMixtapeScore, MixtapeDrum } from './unwrappedMixtapeScore.js';

function frequency(note: number): number {
	return 440 * Math.pow(2, (note - 69) / 12);
}

/** A transfer curve that leaves the signal alone up to -3 dBFS and bends it smoothly so it never passes -1 dBFS. */
function softCeiling(): Float32Array<ArrayBuffer> {
	const knee = 0.708;
	const room = 0.891 - knee;
	const curve = new Float32Array(4097);
	for (let i = 0; i < curve.length; i++) {
		const x = (i / (curve.length - 1)) * 2 - 1;
		const magnitude = Math.abs(x);
		curve[i] = magnitude <= knee ? x : Math.sign(x) * (knee + room * Math.tanh((magnitude - knee) / room));
	}
	return curve;
}

/** Holds a value where it is at `time`, dropping what was scheduled after, so a ramp from there never clicks. */
function hold(param: AudioParam, time: number): void {
	// Firefox has no cancelAndHoldAtTime.
	if (typeof param.cancelAndHoldAtTime === 'function') {
		param.cancelAndHoldAtTime(time);
	} else {
		param.cancelScheduledValues(time);
		param.setValueAtTime(param.value, time);
	}
}

/** Something sounding, so a jump or a pause can quiet it. */
interface IMixtapeVoice {
	readonly sources: readonly AudioScheduledSourceNode[];
	readonly gain: GainNode;
	/** When its envelope starts. */
	readonly start: number;
	readonly end: number;
}

/** Instrument levels, set so the mix peaks well below full scale before the limiter. */
const level = {
	lead: 0.24,
	chorus: 0.05,
	stab: 0.11,
	pad: 0.02,
	bass: 0.14,
	kick: 0.4,
	snare: 0.3,
	snareBody: 0.15,
	hat: 0.25,
	rim: 0.16,
	crash: 0.06,
	sub: 0.14,
	riser: 0.04,
};

/**
 * The band: an electric piano for chat turns, hats for saves, a kit for commits, bass and pads for the chords, all
 * synthesized, through a soft echo and reverb, a master filter for the builds into each milestone, and a compressor
 * used as a limiter. It works the same on a live AudioContext and on an OfflineAudioContext, so the song that renders
 * offline is the song that plays.
 */
export class MixtapeSynth {
	private readonly noise: AudioBuffer;
	private readonly lead: GainNode;
	private readonly pad: GainNode;
	private readonly bass: GainNode;
	private readonly drums: GainNode;
	private readonly hats: GainNode;
	private readonly effects: GainNode;
	private readonly master: BiquadFilterNode;
	private readonly output: GainNode;
	/** Taps the mix before mute, for the level meter. */
	readonly analyser: AnalyserNode;
	private readonly voices: IMixtapeVoice[] = [];
	/** Builds by the row they start on: the row the build cuts out (the breath before the drop) and the milestone's row. */
	private readonly riserStarts = new Map<number, { readonly cut: number; readonly drop: number }>();
	private readonly openCutoff: number;
	/** Pads and bass dip on every kick and swell back, so the mix breathes with the beat. */
	private readonly duck: GainNode;
	/** The song is holding its breath before a drop: pads and bass are let go until the next row that plays. */
	private hushed = false;

	constructor(readonly context: BaseAudioContext, private readonly score: IMixtapeScore, destination: AudioNode) {
		const c = context;
		const random = unwrappedRandom(score.year);
		this.noise = c.createBuffer(1, Math.round(c.sampleRate * 2), c.sampleRate);
		const samples = this.noise.getChannelData(0);
		for (let i = 0; i < samples.length; i++) {
			samples[i] = random() * 2 - 1;
		}

		this.output = c.createGain();
		this.output.gain.value = 1;
		const limiter = c.createDynamicsCompressor();
		limiter.threshold.value = -8;
		limiter.knee.value = 3;
		limiter.ratio.value = 20;
		limiter.attack.value = 0.001;
		limiter.release.value = 0.15;
		const trim = c.createGain();
		trim.gain.value = 0.75;
		// A soft ceiling after the limiter: untouched below -3 dBFS, never above -1 dBFS.
		const ceiling = c.createWaveShaper();
		ceiling.curve = softCeiling();
		ceiling.oversample = '2x';
		this.openCutoff = 9000 + 9000 * score.brightness;
		this.master = c.createBiquadFilter();
		this.master.type = 'lowpass';
		this.master.frequency.value = this.openCutoff;
		this.master.Q.value = 0.5;
		this.master.connect(trim).connect(limiter).connect(ceiling).connect(this.output).connect(destination);
		this.analyser = c.createAnalyser();
		this.analyser.fftSize = 1024;
		ceiling.connect(this.analyser);

		// The room: a short generated reverb and a dotted-eighth echo. Night owls get more of both.
		const reverb = c.createConvolver();
		reverb.buffer = this.impulse(random, 1.6 + 1.2 * score.space);
		const reverbIn = c.createGain();
		reverbIn.gain.value = 0.55 + 0.5 * score.space;
		const reverbTone = c.createBiquadFilter();
		reverbTone.type = 'highpass';
		reverbTone.frequency.value = 220;
		reverbIn.connect(reverbTone).connect(reverb).connect(this.master);
		const delay = c.createDelay(2);
		delay.delayTime.value = score.rowSeconds * 3;
		const feedback = c.createGain();
		feedback.gain.value = 0.26 + 0.18 * score.space;
		const delayTone = c.createBiquadFilter();
		delayTone.type = 'lowpass';
		delayTone.frequency.value = 2400;
		const delayIn = c.createGain();
		delayIn.gain.value = 0.32;
		delayIn.connect(delay).connect(delayTone).connect(feedback).connect(delay);
		delayTone.connect(this.master);
		delayTone.connect(reverbIn);

		this.duck = c.createGain();
		this.duck.connect(this.master);
		const bus = (sendReverb: number, sendDelay: number, filter?: BiquadFilterNode, ducked = false) => {
			const gain = c.createGain();
			(filter ? gain.connect(filter) : gain).connect(ducked ? this.duck : this.master);
			if (sendReverb) {
				const send = c.createGain();
				send.gain.value = sendReverb;
				gain.connect(send).connect(reverbIn);
			}
			if (sendDelay) {
				const send = c.createGain();
				send.gain.value = sendDelay;
				gain.connect(send).connect(delayIn);
			}
			return gain;
		};
		const lowpass = (cutoff: number, q = 0.6) => {
			const filter = c.createBiquadFilter();
			filter.type = 'lowpass';
			filter.frequency.value = cutoff;
			filter.Q.value = q;
			return filter;
		};
		this.lead = bus(0.3, 0.2, lowpass(2600 + 3400 * score.brightness));
		this.pad = bus(0.45, 0, lowpass(900 + 700 * score.brightness, 0.4), true);
		this.bass = bus(0, 0, lowpass(700), true);
		this.drums = bus(0.12, 0);
		this.hats = bus(0.08, 0.05);
		this.effects = bus(0.4, 0);

		// Each big milestone gets a build of up to a bar, starting after the one before it and cutting out for the breath.
		let previous = -score.countIn - 1;
		for (const milestone of score.milestones) {
			if (milestone.minor) {
				continue;
			}
			let cut = milestone.row;
			while (cut > 0 && score.rows[cut - 1]?.breath) {
				cut--;
			}
			const start = Math.max(cut - 16, previous + 2, -score.countIn);
			if (cut - start >= 4) {
				this.riserStarts.set(start, { cut, drop: milestone.row });
			}
			previous = milestone.row;
		}
	}

	/** A generated room: decaying stereo noise, darker as it fades. */
	private impulse(random: () => number, seconds: number): AudioBuffer {
		const rate = this.context.sampleRate;
		const length = Math.round(rate * seconds);
		const buffer = this.context.createBuffer(2, length, rate);
		for (let channel = 0; channel < 2; channel++) {
			const data = buffer.getChannelData(channel);
			let smooth = 0;
			for (let i = 0; i < length; i++) {
				const t = i / rate;
				const darkness = 0.55 - 0.4 * Math.min(1, t / seconds);
				smooth += darkness * ((random() * 2 - 1) - smooth);
				data[i] = t < 0.012 ? 0 : smooth * Math.exp(-t * 6.9 / seconds) * 0.6;
			}
		}
		return buffer;
	}

	private track(sources: AudioScheduledSourceNode[], gain: GainNode, start: number, end: number): void {
		this.voices.push({ sources, gain, start, end });
	}

	/** Forgets voices that have finished, so the list stays short. */
	prune(now: number): void {
		for (let i = this.voices.length - 1; i >= 0; i--) {
			if (this.voices[i].end < now) {
				this.voices.splice(i, 1);
			}
		}
	}

	/** Quiets everything that is sounding or scheduled, quickly but without a click. Echo and reverb ring on. */
	silence(time: number): void {
		for (const voice of this.voices) {
			const gain = voice.gain.gain;
			// Not sounding yet (the lookahead schedules ahead): it never will, and stops before it starts.
			const pending = voice.start >= time;
			if (pending) {
				gain.cancelScheduledValues(time);
				gain.setValueAtTime(0, time);
			} else {
				hold(gain, time);
				gain.linearRampToValueAtTime(0, time + 0.03);
			}
			for (const source of voice.sources) {
				try {
					source.stop(pending ? time : time + 0.04);
				} catch {
					// Already stopped.
				}
			}
		}
		this.voices.length = 0;
		this.master.frequency.cancelScheduledValues(time);
		this.master.frequency.setValueAtTime(this.openCutoff, time);
		hold(this.duck.gain, time);
		this.duck.gain.linearRampToValueAtTime(1, time + 0.03);
		this.hushed = false;
	}

	setMuted(muted: boolean, time: number): void {
		hold(this.output.gain, time);
		this.output.gain.linearRampToValueAtTime(muted ? 0 : 1, time + 0.05);
	}

	/** Starts playing at `row` at `time`: the chord already ringing there, and the build if one is under way. */
	begin(row: number, time: number): void {
		const current = this.score.rows[Math.max(0, row)];
		if (row >= 0 && current && !current.chordChange) {
			this.chord(row, time, 0.12);
		}
		for (const [start, { cut, drop }] of this.riserStarts) {
			if (row > start && row < cut) {
				this.riser(time, time + (cut - row) * this.score.rowSeconds, time + (drop - row) * this.score.rowSeconds, drop);
			}
		}
		if (this.score.rows[row]?.breath) {
			this.hush(time);
		}
	}

	/**
	 * Picks the song back up at `row` after a stall skipped the rows from `from`: only what those rows would have
	 * started (a chord change, a build, a breath), since everything before them is still sounding.
	 */
	catchUp(from: number, row: number, time: number): void {
		const rows = this.score.rows;
		const current = rows[row];
		let chordChanged = false;
		let breathBegan = false;
		for (let r = Math.max(0, from); r < row; r++) {
			chordChanged = chordChanged || !!rows[r]?.chordChange;
			breathBegan = breathBegan || (!!rows[r]?.breath && !rows[r - 1]?.breath);
		}
		if (chordChanged && current && !current.chordChange) {
			this.chord(row, time, 0.12);
		}
		for (const [start, { cut, drop }] of this.riserStarts) {
			if (start >= from && start < row && row < cut) {
				this.riser(time, time + (cut - row) * this.score.rowSeconds, time + (drop - row) * this.score.rowSeconds, drop);
			}
		}
		if (breathBegan && current?.breath) {
			this.hush(time);
		}
	}

	/** Schedules everything on one row: count-in rows are negative, the final chord rings after the last row. */
	row(row: number, time: number): void {
		const score = this.score;
		const build = this.riserStarts.get(row);
		if (build) {
			this.riser(time, time + (build.cut - row) * score.rowSeconds, time + (build.drop - row) * score.rowSeconds, build.drop);
		}
		if (row < 0) {
			if ((row + score.countIn) % 4 === 0) {
				this.rim(time, row === -score.countIn ? 1 : 0.75);
			}
			return;
		}
		const current = score.rows[row];
		if (!current) {
			return;
		}
		if (current.chordChange) {
			this.chord(row, time, 0.3);
		}
		const before = score.rows[row - 1];
		if (current.breath) {
			if (!before?.breath) {
				this.hush(time);
			}
			return;
		}
		if (this.hushed) {
			this.duck.gain.setValueAtTime(1, time);
			this.hushed = false;
		}
		// A little swing on the off 16ths, so the groove leans back. A drop on that row swings with it.
		const swung = time + (row % 2 ? score.rowSeconds * 0.14 : 0);
		this.play(current, swung, false);
		if (current.milestone) {
			this.drop(current, swung);
		}
	}

	/** The breath before a drop: pads and bass let go, and only the echo and reverb ring. */
	private hush(time: number): void {
		this.duck.gain.setTargetAtTime(0, time, 0.012);
		this.hushed = true;
	}

	/** Plays a single row right away, for clicks and scratching. */
	preview(row: IMixtapeRow, time: number): void {
		this.play(row, time, true);
	}

	/** A note you play along with the song: the piano with its shimmer on top. */
	jam(note: number, time: number): void {
		this.electricPiano(note, 0.92, time, 0);
		this.bell(note + 12, 1.4, time);
	}

	private play(row: IMixtapeRow, time: number, preview: boolean): void {
		const index = row.index;
		// Players never hit two notes exactly alike: a small, repeatable variation in loudness.
		const human = (channel: number) => 0.93 + 0.14 * (((index * 2654435761 + channel * 40503) >>> 0) % 1000) / 1000;
		if (row.lead) {
			this.electricPiano(row.lead.note, row.lead.velocity * human(1), time, (index % 7 - 3) * 0.08);
			if (row.chorus) {
				this.bell(row.lead.note + 12, row.lead.velocity, time);
			}
		}
		if (row.hat) {
			this.hat(time, row.hat.velocity * human(2), row.hat.open, index);
		}
		if (row.drum) {
			const velocity = row.drum.velocity * human(3);
			switch (row.drum.kind) {
				case MixtapeDrum.Kick:
					this.kick(time, velocity, index);
					this.pump(time, velocity);
					break;
				case MixtapeDrum.Snare: this.snare(time, velocity, index, false); break;
				case MixtapeDrum.Ghost: this.snare(time, velocity, index, true); break;
			}
		}
		if (row.bass) {
			const length = index === this.score.end ? this.score.ring * this.score.rowSeconds : (preview ? 2 : 3.6) * this.score.rowSeconds;
			this.bassNote(row.bass.note, row.bass.velocity, time, length);
		}
	}

	private pump(time: number, velocity: number): void {
		const gain = this.duck.gain;
		gain.setValueAtTime(1 - 0.38 * velocity, time);
		gain.setTargetAtTime(1, time + 0.015, 0.075);
	}

	private electricPiano(note: number, velocity: number, time: number, pan: number): void {
		const c = this.context;
		const f = frequency(note);
		const carrier = c.createOscillator();
		carrier.frequency.value = f;
		const modulator = c.createOscillator();
		modulator.frequency.value = f;
		const depth = c.createGain();
		depth.gain.setValueAtTime(f * (0.9 + 1.3 * velocity), time);
		depth.gain.setTargetAtTime(f * 0.18, time + 0.004, 0.12);
		modulator.connect(depth).connect(carrier.frequency);
		const gain = c.createGain();
		const decay = 0.42 - 0.18 * Math.min(1, Math.max(0, (note - 60) / 26));
		gain.gain.setValueAtTime(0, time);
		gain.gain.linearRampToValueAtTime(level.lead * velocity, time + 0.005);
		gain.gain.setTargetAtTime(0, time + 0.005, decay);
		const panner = c.createStereoPanner();
		panner.pan.value = pan;
		carrier.connect(gain).connect(panner).connect(this.lead);
		const end = time + decay * 7;
		carrier.start(time);
		modulator.start(time);
		carrier.stop(end);
		modulator.stop(end);
		this.track([carrier, modulator], gain, time, end);
	}

	/** The streak's shimmer: a soft sine an octave above the melody. */
	private bell(note: number, velocity: number, time: number): void {
		const c = this.context;
		const oscillator = c.createOscillator();
		oscillator.frequency.value = frequency(note);
		const gain = c.createGain();
		gain.gain.setValueAtTime(0, time);
		gain.gain.linearRampToValueAtTime(level.chorus * velocity, time + 0.008);
		gain.gain.setTargetAtTime(0, time + 0.008, 0.25);
		oscillator.connect(gain).connect(this.lead);
		oscillator.start(time);
		oscillator.stop(time + 1.8);
		this.track([oscillator], gain, time, time + 1.8);
	}

	private chord(row: number, time: number, attack: number): void {
		const score = this.score;
		const chord = score.rows[row].chord;
		let next = row + 1;
		while (next <= score.end && !score.rows[next].chordChange) {
			next++;
		}
		const final = next > score.end;
		const end = time + (next - row + (final ? score.ring : 0)) * score.rowSeconds;
		const c = this.context;
		const gain = c.createGain();
		gain.gain.setValueAtTime(0, time);
		gain.gain.linearRampToValueAtTime(1, time + attack);
		gain.gain.setValueAtTime(1, Math.max(time + attack, end - (final ? 1.6 : 0.25)));
		gain.gain.linearRampToValueAtTime(0, end + (final ? 0 : 0.35));
		gain.connect(this.pad);
		const sources: OscillatorNode[] = [];
		for (const tone of chord.tones) {
			for (const detune of [-7, 7]) {
				const oscillator = c.createOscillator();
				oscillator.type = 'triangle';
				oscillator.frequency.value = frequency(tone);
				oscillator.detune.value = detune;
				const voice = c.createGain();
				voice.gain.value = level.pad;
				oscillator.connect(voice).connect(gain);
				oscillator.start(time);
				oscillator.stop(end + 0.4);
				sources.push(oscillator);
			}
		}
		this.track(sources, gain, time, end + 0.4);
	}

	private bassNote(note: number, velocity: number, time: number, length: number): void {
		const c = this.context;
		const f = frequency(note);
		const gain = c.createGain();
		gain.gain.setValueAtTime(0, time);
		gain.gain.linearRampToValueAtTime(level.bass * velocity, time + 0.006);
		gain.gain.setTargetAtTime(level.bass * velocity * 0.6, time + 0.006, 0.08);
		gain.gain.setTargetAtTime(0, time + length, 0.03);
		gain.connect(this.bass);
		const fundamental = c.createOscillator();
		fundamental.frequency.value = f;
		const overtone = c.createOscillator();
		overtone.frequency.value = f * 2;
		const overtoneGain = c.createGain();
		overtoneGain.gain.value = 0.28;
		fundamental.connect(gain);
		overtone.connect(overtoneGain).connect(gain);
		const end = time + length + 0.25;
		for (const source of [fundamental, overtone]) {
			source.start(time);
			source.stop(end);
		}
		this.track([fundamental, overtone], gain, time, end);
	}

	private noiseSource(time: number, seed: number, length: number): AudioBufferSourceNode {
		const source = this.context.createBufferSource();
		source.buffer = this.noise;
		const offset = ((seed * 7919) % 997) / 997 * (this.noise.duration - length - 0.05);
		source.start(time, Math.max(0, offset), length);
		return source;
	}

	private kick(time: number, velocity: number, seed: number): void {
		const c = this.context;
		const oscillator = c.createOscillator();
		oscillator.frequency.setValueAtTime(150, time);
		oscillator.frequency.exponentialRampToValueAtTime(54, time + 0.06);
		oscillator.frequency.exponentialRampToValueAtTime(44, time + 0.3);
		const gain = c.createGain();
		gain.gain.setValueAtTime(0, time);
		gain.gain.linearRampToValueAtTime(level.kick * velocity, time + 0.003);
		gain.gain.setTargetAtTime(0, time + 0.012, 0.085);
		oscillator.connect(gain).connect(this.drums);
		oscillator.start(time);
		oscillator.stop(time + 0.6);
		const click = this.noiseSource(time, seed, 0.012);
		const clickTone = c.createBiquadFilter();
		clickTone.type = 'lowpass';
		clickTone.frequency.value = 2600;
		const clickGain = c.createGain();
		clickGain.gain.setValueAtTime(0.06 * velocity, time);
		clickGain.gain.setTargetAtTime(0, time, 0.003);
		click.connect(clickTone).connect(clickGain).connect(gain);
		this.track([oscillator, click], gain, time, time + 0.6);
	}

	private snare(time: number, velocity: number, seed: number, ghost: boolean): void {
		const c = this.context;
		const tail = ghost ? 0.025 : 0.055;
		const gain = c.createGain();
		gain.gain.setValueAtTime(0, time);
		gain.gain.linearRampToValueAtTime(level.snare * velocity, time + 0.002);
		gain.gain.setTargetAtTime(0, time + 0.004, tail);
		const noise = this.noiseSource(time, seed + 31, 0.4);
		const tone = c.createBiquadFilter();
		tone.type = 'bandpass';
		tone.frequency.value = 1900;
		tone.Q.value = 0.7;
		noise.connect(tone).connect(gain).connect(this.drums);
		const body = c.createOscillator();
		body.type = 'triangle';
		body.frequency.setValueAtTime(210, time);
		body.frequency.exponentialRampToValueAtTime(165, time + 0.06);
		const bodyGain = c.createGain();
		bodyGain.gain.setValueAtTime(0, time);
		bodyGain.gain.linearRampToValueAtTime(level.snareBody * velocity * (ghost ? 0.5 : 1), time + 0.002);
		bodyGain.gain.setTargetAtTime(0, time + 0.004, 0.035);
		body.connect(bodyGain).connect(this.drums);
		body.start(time);
		body.stop(time + 0.4);
		this.track([noise, body], gain, time, time + 0.4);
	}

	private hat(time: number, velocity: number, open: boolean, seed: number): void {
		const c = this.context;
		const length = open ? 0.45 : 0.12;
		const noise = this.noiseSource(time, seed + 97, length);
		const tone = c.createBiquadFilter();
		tone.type = 'highpass';
		tone.frequency.value = 7200;
		const gain = c.createGain();
		gain.gain.setValueAtTime(0, time);
		gain.gain.linearRampToValueAtTime(level.hat * velocity * (open ? 0.8 : 1), time + 0.002);
		gain.gain.setTargetAtTime(0, time + 0.003, open ? 0.09 : 0.016);
		const panner = c.createStereoPanner();
		panner.pan.value = 0.22;
		noise.connect(tone).connect(gain).connect(panner).connect(this.hats);
		this.track([noise], gain, time, time + length);
	}

	private rim(time: number, velocity: number): void {
		const c = this.context;
		const oscillator = c.createOscillator();
		oscillator.frequency.value = velocity >= 1 ? 1760 : 1320;
		const gain = c.createGain();
		gain.gain.setValueAtTime(0, time);
		gain.gain.linearRampToValueAtTime(level.rim * velocity, time + 0.002);
		gain.gain.setTargetAtTime(0, time + 0.002, 0.02);
		oscillator.connect(gain).connect(this.drums);
		oscillator.start(time);
		oscillator.stop(time + 0.2);
		this.track([oscillator], gain, time, time + 0.2);
	}

	/**
	 * A build into a milestone: noise rising through a filter while the whole mix gets a little muffled. It cuts out at
	 * `target`, where the breath starts, and the mix opens back up when the milestone drops.
	 */
	private riser(time: number, target: number, dropTime: number, row: number): void {
		const c = this.context;
		const big = this.score.rows[row]?.milestone?.id === 'busiest' || row === this.score.end;
		const noise = c.createBufferSource();
		noise.buffer = this.noise;
		noise.loop = true;
		const tone = c.createBiquadFilter();
		tone.type = 'bandpass';
		tone.Q.value = 1.4;
		tone.frequency.setValueAtTime(500, time);
		tone.frequency.exponentialRampToValueAtTime(6500, target);
		const gain = c.createGain();
		gain.gain.setValueAtTime(0, time);
		gain.gain.linearRampToValueAtTime(level.riser * (big ? 1.3 : 1), target - 0.01);
		gain.gain.linearRampToValueAtTime(0, target + 0.02);
		noise.connect(tone).connect(gain).connect(this.effects);
		noise.start(time);
		noise.stop(target + 0.05);
		this.track([noise], gain, time, target + 0.05);
		this.master.frequency.setValueAtTime(this.openCutoff, time);
		this.master.frequency.exponentialRampToValueAtTime(big ? 1600 : 3200, target - 0.005);
		this.master.frequency.setValueAtTime(this.openCutoff, dropTime);
	}

	/** The drop: a soft crash, a sub that falls away and the chord hit on the piano. A minor one is just the crash. */
	private drop(row: IMixtapeRow, time: number): void {
		const c = this.context;
		const minor = !!row.milestone?.minor;
		const crash = this.noiseSource(time, row.index + 211, 1.9);
		const crashTone = c.createBiquadFilter();
		crashTone.type = 'highpass';
		crashTone.frequency.value = 3800;
		const crashGain = c.createGain();
		crashGain.gain.setValueAtTime(0, time);
		crashGain.gain.linearRampToValueAtTime(level.crash * (minor ? 0.6 : 1), time + 0.004);
		crashGain.gain.setTargetAtTime(0, time + 0.01, 0.5);
		crash.connect(crashTone).connect(crashGain).connect(this.effects);
		this.track([crash], crashGain, time, time + 1.9);
		if (minor) {
			return;
		}
		this.kick(time, 1, row.index + 7);
		this.pump(time, 1);
		const sub = c.createOscillator();
		sub.frequency.setValueAtTime(92, time);
		sub.frequency.exponentialRampToValueAtTime(40, time + 0.7);
		const subGain = c.createGain();
		subGain.gain.setValueAtTime(0, time);
		subGain.gain.linearRampToValueAtTime(level.sub, time + 0.01);
		subGain.gain.setTargetAtTime(0, time + 0.02, 0.22);
		sub.connect(subGain).connect(this.effects);
		sub.start(time);
		sub.stop(time + 1.4);
		this.track([sub], subGain, time, time + 1.4);
		const base = row.chord.tones[0] + 12;
		for (const [index, offset] of [0, row.chord.tones[1] - row.chord.tones[0], 7].entries()) {
			this.stab(base + offset, time + index * 0.012);
		}
	}

	private stab(note: number, time: number): void {
		const c = this.context;
		const f = frequency(note);
		const carrier = c.createOscillator();
		carrier.frequency.value = f;
		const modulator = c.createOscillator();
		modulator.frequency.value = f;
		const depth = c.createGain();
		depth.gain.setValueAtTime(f * 1.6, time);
		depth.gain.setTargetAtTime(f * 0.2, time + 0.004, 0.2);
		modulator.connect(depth).connect(carrier.frequency);
		const gain = c.createGain();
		gain.gain.setValueAtTime(0, time);
		gain.gain.linearRampToValueAtTime(level.stab, time + 0.006);
		gain.gain.setTargetAtTime(0, time + 0.006, 0.55);
		carrier.connect(gain).connect(this.lead);
		carrier.start(time);
		modulator.start(time);
		carrier.stop(time + 3.5);
		modulator.stop(time + 3.5);
		this.track([carrier, modulator], gain, time, time + 3.5);
	}
}

/** Where the song is: playing from an anchor, or parked at a row. */
export const enum MixtapeTransport {
	Stopped,
	Playing,
	Ended,
}

/**
 * Plays the score live. It schedules rows a little ahead on the audio clock and reports the playhead from the page
 * clock, offset by the output latency, so what you see is what you hear. Sound starts only from a click or a key.
 */
export class MixtapePlayer extends Disposable {
	private context: AudioContext | undefined;
	private synth: MixtapeSynth | undefined;
	private readonly timer = this._register(new IntervalTimer());
	private readonly suspendTimer = this._register(new IntervalTimer());
	private state = MixtapeTransport.Stopped;
	private parked: number;
	private anchorRow = 0;
	private anchorAudio = 0;
	private anchorPage = 0;
	private nextRow = 0;
	private muted = false;
	private meter = 0;
	private unavailable = false;
	/** The audio clock when play was pressed; the device has started once its output passes it. */
	private syncFrom = 0;
	private synced = true;
	private playPage = 0;
	private latency = 0;
	/** The first row a stall skipped, until the song picks back up. */
	private skippedFrom: number | undefined;
	private samples: Float32Array<ArrayBuffer> | undefined;
	private readonly onDidChangeEmitter = this._register(new Emitter<void>());
	/** The transport started, paused, jumped or ended. */
	readonly onDidChange: Event<void> = this.onDidChangeEmitter.event;

	constructor(private readonly score: IMixtapeScore, private readonly targetWindow: Window & typeof globalThis) {
		super();
		this.parked = -score.countIn;
		this._register(toDisposable(() => {
			void this.context?.close().catch(() => { });
		}));
	}

	get transport(): MixtapeTransport {
		return this.state;
	}

	get isMuted(): boolean {
		return this.muted;
	}

	/** The playhead in rows, fractional while playing. */
	position(): number {
		if (this.state !== MixtapeTransport.Playing) {
			return this.parked;
		}
		// Until the device runs, the picture waits on the first row, so it never runs ahead of the sound (and never
		// steps back when the sound starts late).
		if (!this.synced) {
			return this.anchorRow;
		}
		const elapsed = (this.targetWindow.performance.now() - this.anchorPage) / 1000;
		return this.anchorRow + Math.max(0, elapsed) / this.score.rowSeconds;
	}

	/** The output level from 0 to 1, quick to rise and slower to fall, for the gutter's meter. */
	level(): number {
		const analyser = this.synth?.analyser;
		if (!analyser || this.state !== MixtapeTransport.Playing) {
			this.meter = 0;
			return 0;
		}
		const samples = this.samples ??= new Float32Array(analyser.fftSize);
		analyser.getFloatTimeDomainData(samples);
		let sum = 0;
		for (let i = 0; i < samples.length; i++) {
			sum += samples[i] * samples[i];
		}
		const decibels = 10 * Math.log10(sum / samples.length + 1e-10);
		const target = Math.max(0, Math.min(1, (decibels + 42) / 36));
		this.meter = target > this.meter ? target : this.meter * 0.9 + target * 0.1;
		return this.meter;
	}

	/** The last row the song plays, ring included. */
	private get final(): number {
		return this.score.end + this.score.ring;
	}

	private ensureContext(): MixtapeSynth | undefined {
		if (!this.synth && !this.unavailable) {
			const AudioContextCtor = this.targetWindow.AudioContext;
			if (!AudioContextCtor) {
				return undefined;
			}
			try {
				this.context = new AudioContextCtor({ latencyHint: 'interactive' });
				this.synth = new MixtapeSynth(this.context, this.score, this.context.destination);
				this.synth.setMuted(this.muted, this.context.currentTime);
			} catch {
				// No sound then, and no retry: the picture plays on its own.
				void this.context?.close().catch(() => { });
				this.context = undefined;
				this.synth = undefined;
				this.unavailable = true;
			}
		}
		this.suspendTimer.cancel();
		// Always: Firefox and Safari report 'running' until a suspend lands, and a play in between must still wake it.
		if (this.context && this.context.state !== 'closed') {
			void this.context.resume().catch(() => { });
		}
		return this.synth;
	}

	/** Plays from `row`, or from where the playhead is parked. Call from a click or a key. */
	play(row = this.parked): void {
		const start = row >= this.final ? -this.score.countIn : Math.max(-this.score.countIn, Math.floor(row));
		const synth = this.ensureContext();
		const context = this.context;
		const latency = context ? (context.outputLatency || context.baseLatency || 0) : 0;
		const lead = 0.06;
		this.anchorRow = start;
		this.anchorAudio = (context?.currentTime ?? 0) + lead;
		this.playPage = this.targetWindow.performance.now();
		this.anchorPage = this.playPage + (lead + latency) * 1000;
		this.latency = latency;
		this.syncFrom = context?.currentTime ?? 0;
		this.synced = !context;
		this.skippedFrom = undefined;
		this.nextRow = start;
		this.state = MixtapeTransport.Playing;
		synth?.silence(context!.currentTime);
		synth?.begin(start, this.anchorAudio);
		this.tick();
		this.timer.cancelAndSet(() => this.tick(), 25, this.targetWindow);
		this.onDidChangeEmitter.fire();
	}

	/** Stops the sound and parks the playhead where it is. */
	pause(): void {
		if (this.state !== MixtapeTransport.Playing) {
			return;
		}
		this.parked = Math.floor(this.position());
		this.stopSound();
		this.state = MixtapeTransport.Stopped;
		this.onDidChangeEmitter.fire();
	}

	toggle(): void {
		if (this.state === MixtapeTransport.Playing) {
			this.pause();
		} else {
			this.play();
		}
	}

	/** Moves the playhead; keeps playing from there when playing. */
	seek(row: number): void {
		const target = Math.max(-this.score.countIn, Math.min(this.score.end, Math.round(row)));
		if (this.state === MixtapeTransport.Playing) {
			this.play(target);
		} else {
			this.parked = target;
			if (this.state === MixtapeTransport.Ended) {
				this.state = MixtapeTransport.Stopped;
			}
			this.onDidChangeEmitter.fire();
		}
	}

	/** Parks the playhead at the start of the count-in, quietly. */
	reset(): void {
		this.stopSound();
		this.state = MixtapeTransport.Stopped;
		this.parked = -this.score.countIn;
		this.onDidChangeEmitter.fire();
	}

	/** Plays one row right now: a click on a day, or a day passing under a scratch. */
	preview(row: number, delay = 0): void {
		const current = this.score.rows[row];
		const synth = this.ensureContext();
		if (current && synth && this.context) {
			synth.prune(this.context.currentTime);
			synth.preview(current, this.context.currentTime + 0.01 + delay);
		}
		this.restLater();
	}

	/** Plays one of the score's eight jam notes right now. Call from a key. */
	jam(index: number): void {
		const note = this.score.jam[index];
		const synth = this.ensureContext();
		if (note !== undefined && synth && this.context) {
			synth.prune(this.context.currentTime);
			synth.jam(note, this.context.currentTime + 0.005);
		}
		this.restLater();
	}

	/** Rests the audio device soon, for a hidden editor. Playing again wakes it. */
	rest(): void {
		this.restLater(300);
	}

	setMuted(muted: boolean): void {
		this.muted = muted;
		if (this.synth && this.context) {
			this.synth.setMuted(muted, this.context.currentTime);
		}
		this.onDidChangeEmitter.fire();
	}

	private stopSound(): void {
		this.timer.cancel();
		if (this.context && this.synth) {
			this.synth.silence(this.context.currentTime);
		}
		this.restLater();
	}

	/** Lets the echo and reverb ring out, then rests the audio device until the next sound. */
	private restLater(delay = 3000): void {
		const context = this.context;
		if (!context) {
			return;
		}
		this.suspendTimer.cancelAndSet(() => {
			this.suspendTimer.cancel();
			if (this.state !== MixtapeTransport.Playing && context.state === 'running') {
				void context.suspend().catch(() => { });
			}
		}, delay, this.targetWindow);
	}

	/**
	 * Starts the picture when the sound starts. Once the device's output passes the moment Play was pressed, its own
	 * clock tells when the first row is heard. Without output timestamps it estimates from the reported latency, and
	 * with no running clock at all the picture goes on its own after a second.
	 */
	private sync(context: AudioContext): void {
		const pageNow = this.targetWindow.performance.now();
		const stamp = typeof context.getOutputTimestamp === 'function' ? context.getOutputTimestamp() : undefined;
		const contextTime = stamp?.contextTime ?? 0;
		const performanceTime = stamp?.performanceTime ?? 0;
		let page: number | undefined;
		if (contextTime > this.syncFrom && performanceTime > 0) {
			page = performanceTime + (this.anchorAudio - contextTime) * 1000;
		} else if (context.currentTime > this.syncFrom + 0.3) {
			// A fresh context reports its output latency only once it runs.
			page = pageNow + (this.anchorAudio - context.currentTime + (context.outputLatency || this.latency)) * 1000;
		} else if (pageNow - this.playPage > 1000) {
			page = pageNow;
		}
		if (page !== undefined) {
			this.synced = true;
			this.anchorPage = Math.min(page, pageNow + 1000);
		}
	}

	private tick(): void {
		const synth = this.synth;
		const context = this.context;
		if (context && !this.synced) {
			this.sync(context);
		}
		const now = context?.currentTime ?? 0;
		const horizon = now + 0.15;
		while (this.nextRow <= this.final) {
			const time = this.anchorAudio + (this.nextRow - this.anchorRow) * this.score.rowSeconds;
			if (context && time > horizon) {
				break;
			}
			if (!context && this.nextRow > this.position() + 2) {
				break;
			}
			if (context && time < now - 0.03) {
				// After a stall, rows that should already have sounded are skipped rather than played all at once.
				this.skippedFrom ??= this.nextRow;
			} else {
				if (this.skippedFrom !== undefined) {
					synth?.catchUp(this.skippedFrom, this.nextRow, time);
					this.skippedFrom = undefined;
				}
				synth?.row(this.nextRow, time);
			}
			this.nextRow++;
		}
		synth?.prune(now);
		if (this.position() >= this.final) {
			this.timer.cancel();
			this.state = MixtapeTransport.Ended;
			this.parked = this.final;
			this.stopSound();
			this.onDidChangeEmitter.fire();
		}
	}
}
