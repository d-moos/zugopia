/**
 * Sound of the game: decides what is heard, and when. synth.ts makes the sounds, mixer.ts plays them,
 * surroundings.ts says what is nearby.
 *
 * main.ts calls frame() once per frame. That only looks at the player's feet and vehicle; everything
 * about the surroundings happens in tick(), four times a second. Nothing is built before the player's
 * first click or key press (browsers forbid sound until then), so loading is not slowed down, and
 * nothing runs while the sound is off or the tab is hidden.
 */
import type { Object3D, Vector3 } from "three";
import { dataUrl } from "../maps";
import { rpgEvents } from "../rpg/core/events";
import { useRpgStore } from "../rpg/core/store";
import { hudLive, useHudStore, type SoundLevel, type TravelMode } from "../ui/hud/hudBridge";
import { useQuestFeed, type QuestNoticeKind } from "../ui/hud/questFeed";
import type { ChunkManager } from "../v3/chunkManager";
import type { ChibiExplorerV3 } from "../v3/player";
import type { GlobalTerrainSampler, WorldManifest } from "../v3/types";
import type { BakedSound } from "./bake.worker";
import { Mixer } from "./mixer";
import { bellTowers, smooth, Surroundings } from "./surroundings";
import { BIRDS, COWBELLS, STEPS, type SoundId } from "./synth";

export interface GameAudioDeps {
  player: ChibiExplorerV3;
  sampler: GlobalTerrainSampler;
  chunkManager: ChunkManager;
  manifest: WorldManifest;
  /** Holds the moving vehicles, named "vehicle-..." in transit.ts. */
  transit: Object3D;
}

/** A moving train, funicular or ship, with its position at the last update. */
interface Vehicle {
  at: Vector3;
  x: number;
  z: number;
  /** Trains only: how loud it rolls (the little funicular less). */
  weight: number;
}

/** What the audio needs to know of an interior scene (BuiltInteriorScene fits). */
interface Indoors {
  playerPos: { x: number; z: number };
}

const TICK = 0.25;
/** Even with every sound at once "loud" peaks 4 dB below clipping (measured offline). */
const VOLUME: Record<SoundLevel, number> = { off: 0, quiet: 0.3, normal: 0.7, loud: 1.2 };
const NOTICE_CHIME: Record<QuestNoticeKind, SoundId> = {
  new: "questNew",
  updated: "questUpdated",
  complete: "questDone",
  discovered: "discovered",
};

const BELL_RANGE = 480;
const TRAIN_RANGE = 200;
/** A ship sounds its horn this close to a landing or to the player, if the player is within HORN_RANGE. */
const HORN_SPOT = 90;
const HORN_RANGE = 700;
const QUARTER_MS = 15 * 60 * 1000;
/** Hearing distance shrinks to nothing between these camera distances: from up there only the wind is left. */
const ZOOM_NEAR = 110;
const ZOOM_FAR = 900;

const between = (a: number, b: number) => a + Math.random() * (b - a);
const pick = <T>(list: readonly T[]): T => list[Math.floor(Math.random() * list.length)];

export class GameAudio {
  private ctx: AudioContext | null = null;
  private mixer: Mixer | null = null;
  private around: Surroundings | null = null;
  private towers: { x: number; z: number }[] = [];

  private awake = false;
  private trains: Vehicle[] = [];
  private ships: Vehicle[] = [];
  private landings: { x: number; z: number }[] = [];
  private hornIn = 20;

  private tickTimer = 0;
  private lastMode: TravelMode = "walk";
  private wasIndoors = false;
  private lastX = 0;
  private lastZ = 0;
  private stepIndex = 0;
  private stepSide = 1;
  private lastHop = 0;
  private indoorX = 0;
  private indoorZ = 0;
  private indoorPhase = 0;

  private gust = 0.5;
  private birdIn = 2;
  private cowIn = 6;
  private nextQuarter = 0;
  private strokesLeft = 0;
  private strokeIn = 0;
  private strokeSound: SoundId = "bellHour";

  private talkTimer = 0;
  private talkLength = -1;
  private chimeFreeAt = 0;
  private lastNotice = 0;

  constructor(private readonly deps: GameAudioDeps) {
    if (typeof AudioContext === "undefined") return; // no Web Audio: the game is simply silent

    // Kept for good: a browser may stop the sound again (phone call, sleep) and wants a new gesture then
    const wake = () => this.wake();
    for (const type of ["pointerdown", "keydown", "touchend"]) window.addEventListener(type, wake, { capture: true, passive: true });
    document.addEventListener("visibilitychange", () => (document.hidden ? this.sleep() : this.ctx && this.wake()));
    useHudStore.subscribe((s, prev) => {
      if (s.sound !== prev.sound) this.onSoundSetting(s.sound);
    });

    // One listener for every HUD button, present and future
    document.getElementById("rpg-ui-root")?.addEventListener(
      "click",
      (e) => {
        if (e.target instanceof Element && e.target.closest("button, [role=button]")) this.play("click", 1, between(0.96, 1.05));
      },
      true
    );
    useRpgStore.subscribe((s, prev) => {
      if (s.journalOpen !== prev.journalOpen) this.play("page", 1, s.journalOpen ? 1 : 0.86);
    });
    // The feed drops silent quest starts, restored saves and the starting area, and shows one notice at a
    // time: chiming with its banner gets all of that right.
    useQuestFeed.subscribe((s) => {
      if (!s.current || s.current.id === this.lastNotice) return;
      this.lastNotice = s.current.id;
      this.chime(NOTICE_CHIME[s.current.kind]);
    });
    rpgEvents.on("item_acquired", () => this.chime("item"));
  }

  // ---------------------------------------------------------------- on and off

  private wake() {
    const level = useHudStore.getState().sound;
    if (level === "off" || document.hidden) return;
    if (!this.ctx) this.build();
    if (!this.ctx || !this.mixer) return;
    if (!this.awake) this.mixer.setVolume(VOLUME[level], 0.15);
    this.awake = true;
    // Without a gesture the browser leaves the promise pending; the next click tries again
    if (this.ctx.state !== "running") this.ctx.resume().catch(() => {});
  }

  /** Fades out and stops the audio thread. */
  private sleep() {
    if (!this.ctx || !this.mixer) return;
    this.awake = false;
    this.mixer.setVolume(0, 0.02);
    window.setTimeout(() => {
      if (document.hidden || useHudStore.getState().sound === "off") this.ctx?.suspend().catch(() => {});
    }, 120);
  }

  private build() {
    const { manifest, sampler, chunkManager, player, transit } = this.deps;
    try {
      // "balanced": a few ms more delay than "interactive", for fewer wake-ups of the audio thread
      this.ctx = new AudioContext({ latencyHint: "balanced" });
      this.mixer = new Mixer(this.ctx);
      const baker = new Worker(new URL("./bake.worker.ts", import.meta.url), { type: "module" });
      baker.onmessage = (e: MessageEvent<BakedSound>) => this.mixer?.add(e.data.id, e.data.channels);
    } catch {
      this.ctx = null;
      return;
    }
    this.around = new Surroundings(manifest, sampler, chunkManager);
    this.towers = bellTowers(manifest);
    this.landings = manifest.transitStops.filter((s) => s.mode === "ship");
    for (const o of transit.children) {
      const v: Vehicle = { at: o.position, x: o.position.x, z: o.position.z, weight: o.name === "vehicle-funicular" ? 0.6 : 1 };
      if (o.name === "vehicle-train" || o.name === "vehicle-funicular") this.trains.push(v);
      else if (o.name === "vehicle-ship") this.ships.push(v);
    }
    this.nextQuarter = Math.ceil(Date.now() / QUARTER_MS) * QUARTER_MS;
    this.lastX = player.position.x;
    this.lastZ = player.position.z;
    // Already in the browser's cache: the road markings layer loaded it
    fetch(dataUrl("tlm/roadmarks.json"))
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null)
      .then((marks) => this.around?.setRoads(marks?.dashes ?? null));
  }

  private onSoundSetting(level: SoundLevel) {
    if (level === "off") {
      this.sleep();
      return;
    }
    this.awake = false; // so the volume is set again
    this.wake();
    // A sample at the new level, once the context is really running
    this.ctx?.resume().then(() => this.play("item", 0.8), () => {});
  }

  private get running(): boolean {
    return this.ctx !== null && this.ctx.state === "running";
  }

  private play(id: SoundId, gain = 1, rate = 1, pan = 0, outside = false) {
    if (this.running) this.mixer!.play(id, { gain, rate, pan, outside });
  }

  /** Chimes that come together (a reward with a finished quest) follow each other instead of clashing. */
  private chime(id: SoundId) {
    if (!this.running) return;
    const now = this.ctx!.currentTime;
    const at = Math.max(now, this.chimeFreeAt);
    if (at - now > 1.5) return;
    this.chimeFreeAt = at + (id === "item" ? 0.3 : 0.9);
    this.mixer!.play(id, { delay: at - now });
  }

  // ---------------------------------------------------------------- every frame

  frame(dt: number, indoors: Indoors | null) {
    if (!this.running) return;
    const player = this.deps.player;
    if (indoors) this.indoorSteps(dt, indoors.playerPos);
    else this.steps();
    if (useRpgStore.getState().mode === "DIALOGUE") this.talk(dt);
    else this.talkLength = -1;

    this.tickTimer += dt;
    if (this.tickTimer < TICK && player.mode === this.lastMode && (indoors !== null) === this.wasIndoors) return;
    this.tick(Math.max(0.05, this.tickTimer), indoors !== null);
    this.tickTimer = 0;
  }

  /** A foot lands whenever the walk animation's bounce touches the ground, once per half cycle. */
  private steps() {
    const player = this.deps.player;
    const hop = player["hopOffset"];
    const walking = player.mode === "walk";
    if (walking || player.mode === "bike") {
      if (hop > 0 && this.lastHop === 0) this.play("hop", this.nearGain(), between(0.95, 1.06));
      else if (hop === 0 && this.lastHop > 0) this.step(1.5);
    }
    this.lastHop = hop;
    const index = walking ? Math.floor(player["walkCycle"] / Math.PI) : 0;
    if (index > this.stepIndex && hop === 0) this.step(1);
    this.stepIndex = index;
  }

  private step(gain: number, inside = false) {
    const { x, z } = this.deps.player.position;
    const soft = !inside && (this.around!.forest || this.deps.chunkManager.isGrassAt(x, z));
    this.stepSide = -this.stepSide;
    const set = inside ? STEPS.wood : soft ? STEPS.grass : STEPS.stone;
    this.play(pick(set), gain * between(0.75, 1.05) * (inside ? 1 : this.nearGain()), between(0.92, 1.08), this.stepSide * 0.08);
  }

  private indoorSteps(dt: number, p: { x: number; z: number }) {
    const moved = p.x !== this.indoorX || p.z !== this.indoorZ;
    this.indoorX = p.x;
    this.indoorZ = p.z;
    // Same pace as the bounce in interiorBuilder.ts
    this.indoorPhase = moved ? this.indoorPhase + dt * 11 : Math.PI * 0.6;
    if (this.indoorPhase >= Math.PI) {
      this.indoorPhase -= Math.PI;
      this.step(0.9, true);
    }
  }

  /** The player's own sounds shrink with the zoom, but the helicopter is still heard from afar. */
  private nearGain(): number {
    return 1 - 0.85 * smooth(ZOOM_NEAR, 600, hudLive.camDistance);
  }

  /**
   * Speech blips while a line is typed. The box keeps the letters still to come in .hud-dlg-ghost
   * (DialogueScene.tsx): when that gets shorter, someone is talking. So pauses and skipping just work.
   */
  private talk(dt: number) {
    this.talkTimer += dt;
    if (this.talkTimer < 0.085) return;
    this.talkTimer = 0;
    const left = document.querySelector(".hud-dlg-ghost")?.textContent?.length ?? 0;
    const typing = left > 0 && this.talkLength > 0 && left < this.talkLength;
    this.talkLength = left;
    if (!typing) return;
    const st = useRpgStore.getState();
    const talk = st.activeDialogue;
    const speaker =
      st.bundle?.dialogues.find((d) => d.id === talk?.dialogueId)?.nodes.find((n) => n.id === talk?.nodeId)?.speakerNpcId ?? "";
    // Everyone keeps the same voice: its pitch comes from the name
    let voice = 7;
    for (let i = 0; i < speaker.length; i++) voice = (voice * 31 + speaker.charCodeAt(i)) % 997;
    this.play("blip", between(0.75, 1), (0.8 + (voice / 997) * 0.6) * between(0.93, 1.08));
  }

  // ---------------------------------------------------------------- four times a second

  private tick(dt: number, indoors: boolean) {
    const mixer = this.mixer!;
    const around = this.around!;
    const { player, sampler } = this.deps;
    const { x, y, z } = player.position;
    mixer.sweep();
    if (indoors !== this.wasIndoors) {
      this.wasIndoors = indoors;
      mixer.setIndoors(indoors);
    }

    const st = useRpgStore.getState();
    const night = st.timeSlice === "night";
    const raining = st.weather === "rain";
    around.update(x, z);

    // How much of the ground is still heard from the camera and the helicopter
    const aloft = player.mode === "heli" ? Math.max(0, y - sampler.standY(x, z, 0.24)) : 0;
    const high = smooth(ZOOM_NEAR, ZOOM_FAR, hudLive.camDistance);
    const ground = (1 - high) * (1 - smooth(12, 140, aloft));

    // Wind: always a breath, stronger up the mountain and from far above, never steady
    this.gust += (Math.random() - this.gust) * 0.12;
    const wind = 0.16 + 0.42 * smooth(60, 480, y) + 0.34 * high + 0.25 * smooth(10, 200, aloft) + (raining ? 0.1 : 0);
    const blow = Math.min(1, wind) * (0.65 + this.gust * 0.7);
    mixer.setLayer("wind", blow, 1.2, 0.9 + this.gust * 0.2, 260 + 1100 * blow);

    mixer.setLayer("lake", around.lake * ground, 0.9, 0.97, 9000, this.panTo(around.lakeX, around.lakeZ) * (1 - around.lake));
    mixer.setLayer("stream", around.stream * ground, 0.6, 1.02, 9000, this.panTo(around.streamX, around.streamZ) * 0.7);
    mixer.setLayer("rain", raining ? 0.35 + 0.65 * ground : 0, 1);
    mixer.setLayer("crickets", night && !raining ? around.green * ground * (1 - 0.6 * around.traffic) : 0, 1.5);

    this.vehicle(dt, indoors);
    this.rails(dt, x, z, ground);
    this.horn(dt, x, z, night || indoors, ground);
    this.birds(dt, night, raining, ground);
    this.cows(dt, night, raining, ground);
    this.bells(dt, x, z, ground);
  }

  private vehicle(dt: number, indoors: boolean) {
    const mixer = this.mixer!;
    const { player } = this.deps;
    const moved = Math.hypot(player.position.x - this.lastX, player.position.z - this.lastZ);
    this.lastX = player.position.x;
    this.lastZ = player.position.z;
    // Further than any vehicle gets in one update: a teleport
    const speed = moved > 60 ? 0 : moved / dt;
    const mode = player.mode;
    const switched = mode !== this.lastMode;
    this.lastMode = mode;
    const near = indoors ? 0 : this.nearGain(); // parked outside

    // Rolling to a stop, the ticks slow down while they fade
    const riding = mode === "bike" && speed > 1;
    mixer.setLayer("bike", riding ? near : 0, riding ? 0.12 : switched ? 0.05 : 0.4, riding ? 0.6 + speed / 110 : 0.45);
    mixer.setLayer("boat", mode === "boat" ? (speed > 1 ? 1 : 0.5) * near : 0, 0.3, speed > 1 ? 0.95 + speed / 220 : 0.68);
    mixer.setLayer("rotor", mode === "heli" ? (speed > 1 ? 1 : 0.8) * (indoors ? 0 : Math.max(0.35, near)) : 0, 0.4, speed > 1 ? 1.06 : 0.97, 1600);
  }

  /** Rumble of the nearest train under way. They are fast: the level aims at where it will be by the next update. */
  private rails(dt: number, x: number, z: number, ground: number) {
    let level = 0;
    let rate = 1;
    let fromX = 0;
    let fromZ = 0;
    for (const v of this.trains) {
      const mx = v.at.x - v.x;
      const mz = v.at.z - v.z;
      v.x = v.at.x;
      v.z = v.at.z;
      const moved = Math.hypot(mx, mz);
      // Standing at the terminus, or set down elsewhere while the player was indoors
      if (moved < 0.05 || moved > 400) continue;
      const t = Math.max(0, Math.min(1, ((x - v.x) * mx + (z - v.z) * mz) / (moved * moved)));
      const px = v.x + mx * t;
      const pz = v.z + mz * t;
      const near = 1 - smooth(12, TRAIN_RANGE, Math.hypot(px - x, pz - z));
      const speed = moved / dt;
      const loud = near * v.weight * smooth(0, 15, speed);
      if (loud <= level) continue;
      level = loud;
      rate = 0.85 + 0.3 * smooth(10, 200, speed);
      fromX = px;
      fromZ = pz;
    }
    this.mixer!.setLayer("train", level * ground, 0.28, rate, 9000, level > 0 ? this.panTo(fromX, fromZ) * 0.7 : 0);
  }

  /** Now and then a steamer greets a landing, or the player it passes. */
  private horn(dt: number, x: number, z: number, quiet: boolean, ground: number) {
    this.hornIn -= dt;
    if (this.hornIn > 0 || quiet) return;
    for (const v of this.ships) {
      const d = Math.hypot(v.at.x - x, v.at.z - z);
      if (d > HORN_RANGE) continue;
      if (d > HORN_SPOT && !this.landings.some((l) => Math.hypot(l.x - v.at.x, l.z - v.at.z) < HORN_SPOT)) continue;
      this.hornIn = between(110, 220);
      this.mixer!.play("shipHorn", {
        gain: (1 - 0.75 * (d / HORN_RANGE)) * (0.4 + 0.6 * ground),
        rate: between(0.97, 1.03),
        pan: this.panTo(v.at.x, v.at.z) * 0.6,
        outside: true,
      });
      return;
    }
  }

  private birds(dt: number, night: boolean, raining: boolean, ground: number) {
    this.birdIn -= dt;
    if (this.birdIn > 0) return;
    const slice = useRpgStore.getState().timeSlice;
    const around = this.around!;
    const mood = night ? 0 : slice === "morning" ? 1.25 : slice === "golden" ? 0.8 : 1;
    const level = Math.min(1, around.green * mood * (raining ? 0.25 : 1) * (1 - 0.75 * around.traffic)) * ground;
    if (level < 0.05) {
      this.birdIn = 1.5;
      return;
    }
    this.birdIn = between(0.6, 1.5) * (1.6 + 7 * (1 - level));
    const bird = pick(BIRDS);
    const gain = between(0.35, 1) * (0.4 + 0.6 * level);
    const rate = between(0.92, 1.08);
    const pan = between(-0.8, 0.8);
    this.mixer!.play(bird, { gain, rate, pan, outside: true });
    // Now and then another of its kind answers from further away
    if (Math.random() < 0.3) this.mixer!.play(bird, { gain: gain * 0.4, rate: rate * 1.03, pan: -pan, delay: between(1.6, 2.6), outside: true });
  }

  /** Cowbells on open meadows, more of them the higher one gets. */
  private cows(dt: number, night: boolean, raining: boolean, ground: number) {
    this.cowIn -= dt;
    if (this.cowIn > 0) return;
    const { open, traffic } = this.around!;
    const alp = smooth(40, 300, this.deps.player.position.y);
    const level = night ? 0 : open * (1 - traffic) * (0.45 + 0.55 * alp) * (raining ? 0.5 : 1) * ground;
    this.cowIn = level < 0.1 ? 3 : between(6, 20) * (1.5 - 0.9 * alp);
    if (level < 0.1) return;
    const herd = Math.random() < 0.4 ? 2 : 1;
    for (let i = 0; i < herd; i++) {
      this.mixer!.play(pick(COWBELLS), {
        gain: level * between(0.4, 1),
        rate: between(0.94, 1.06),
        pan: between(-0.8, 0.8),
        delay: i * between(0.3, 1.2),
        outside: true,
      });
    }
  }

  /** The towers strike the real time, like their clock faces show: 1-3 light strokes per quarter, then the hour. */
  private bells(dt: number, x: number, z: number, ground: number) {
    const now = Date.now();
    if (now >= this.nextQuarter) {
      const quarter = new Date(this.nextQuarter).getMinutes() / 15;
      const late = now - this.nextQuarter > 5000; // the tab was asleep
      this.nextQuarter = Math.ceil((now + 1) / QUARTER_MS) * QUARTER_MS;
      if (!late) this.strike(quarter === 0 ? new Date(now).getHours() % 12 || 12 : quarter, quarter !== 0);
    }
    if (this.strokesLeft === 0) return;
    this.strokeIn -= dt;
    if (this.strokeIn > 0) return;
    this.strokesLeft--;
    this.strokeIn = this.strokeSound === "bellHour" ? 2 : 1.25;
    let best = BELL_RANGE;
    let tower: { x: number; z: number } | null = null;
    for (const t of this.towers) {
      const d = Math.hypot(t.x - x, t.z - z);
      if (d < best) {
        best = d;
        tower = t;
      }
    }
    if (!tower) return;
    const near = 1 - best / BELL_RANGE;
    this.mixer!.play(this.strokeSound, { gain: near * (0.4 + 0.6 * ground), pan: this.panTo(tower.x, tower.z) * 0.6, outside: true });
  }

  /** Starts the bells by hand (console: __zugopia.audio.strike(3)). */
  strike(strokes: number, quarter = false) {
    this.strokesLeft = strokes;
    this.strokeIn = 0;
    this.strokeSound = quarter ? "bellQuarter" : "bellHour";
  }

  /** -1 (left of the screen) .. 1 (right) for a place in the world. */
  private panTo(x: number, z: number): number {
    const dx = x - hudLive.x;
    const dz = z - hudLive.z;
    const d = Math.hypot(dx, dz);
    if (d < 1) return 0;
    return ((dx * Math.cos(hudLive.camYaw) - dz * Math.sin(hudLive.camYaw)) / d) * Math.min(1, d / 30);
  }

  /** For checks from the console. */
  snapshot() {
    return { state: this.ctx?.state ?? "none", time: this.ctx?.currentTime ?? 0, around: this.around, ...this.mixer?.snapshot() };
  }
}
