import type { MediaItem, MemberTaste, Taste, TastePairs, TasteView, tasteBody } from "@gadaboo/contracts";
import type { z } from "zod";
import type { AuthUser } from "../../auth";
import { nowIso } from "../../ids";
import type { Repositories } from "../../repositories";
import type { TastePlaceRow } from "../../repositories/taste";
import { budgetState, type AiBudget } from "../ai-budget";
import type { Media } from "../media/service";
import { RateLimiter } from "../rate-limit";
import type { QuizTaste } from "../recommend/core";
import { PAIR_CATEGORIES, pickPairs, seedOf } from "./pairs";
import { plainPersona, type PersonaInput, type PersonaWriter } from "./persona";
import { answered, parseTaste, publicTaste, type PersonTaste } from "./profile";
import { tripTastes } from "./prompt";

type Log = { warn(obj: unknown, msg?: string): void };

export interface TasteDeps {
  repos: Repositories;
  media: Pick<Media, "forPlaces">;
  /** Gemini's persona writer; null when Gemini isn't set up (the plain line is used). */
  writer: PersonaWriter | null;
  ai: Pick<AiBudget, "run" | "spentToday" | "settings">;
  log: Log;
}

/** Gemini persona lines per person per minute; past it, the plain line. */
const PERSONAS_PER_MINUTE = 3;
const PERSONA_TIMEOUT_MS = 8000;
/** Catalogue places among a city's best this far down can be in a pair. */
const PAIR_MAX_RANK = 30;

/** The answers the persona is written from: when these change, Gadaboo writes a new one. */
const personaKey = (t: Pick<Taste, "pace" | "tags" | "likes" | "dislikes" | "splurge" | "save">) =>
  JSON.stringify([t.pace, [...t.tags].sort(), [...t.likes].sort(), [...t.dislikes].sort(), [...t.splurge].sort(), [...t.save].sort()]);

const firstPhoto = (items: MediaItem[] | undefined) => items?.find((i) => i.kind === "image") ?? null;

function withTimeout<T>(ms: number, work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([work, new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error("persona timed out")), ms)))]).finally(() => clearTimeout(timer));
}

/**
 * Each person's taste quiz (spec feature 6): reading and saving it with its persona line, the "this or that" pairs,
 * what other members may see, and the quiz as the recommender reads it.
 */
export function createTasteService(deps: TasteDeps) {
  const { repos, log } = deps;
  const limiter = new RateLimiter();

  async function view(userId: string): Promise<TasteView> {
    const taste = parseTaste(await repos.taste.get(userId));
    return { asked: taste !== null, taste };
  }

  /** The persona line: Gemini's when it's set up and allowed, else the plain one. Never fails. */
  async function writePersona(user: AuthUser, input: PersonaInput): Promise<string> {
    const plain = plainPersona(input);
    const writer = deps.writer;
    if (!writer) return plain;
    if (limiter.take(user.id, PERSONAS_PER_MINUTE) !== null) return plain;
    try {
      // Guests are paused first when Gadaboo's daily budget runs low; a persona line isn't worth spending on then.
      const state = budgetState(await deps.ai.spentToday(), deps.ai.settings.dailyBudgetUsd);
      if (state === "members_only" || (state === "guests_paused" && user.guest)) return plain;
      const line = await deps.ai.run(user, null, () => withTimeout(PERSONA_TIMEOUT_MS, writer.write(input)));
      return line ?? plain;
    } catch (err) {
      log.warn({ err }, "taste: Gemini didn't write a persona line; using the plain one");
      return plain;
    }
  }

  async function save(user: AuthUser, body: z.output<typeof tasteBody>): Promise<TasteView> {
    const before = parseTaste(await repos.taste.get(user.id));
    if (body.skipped) {
      // "Not now" never wipes answers someone already gave.
      if (answered(before)) return { asked: true, taste: before };
      const skipped: Taste = { ...emptyTaste(), skipped: true, updatedAt: nowIso() };
      await repos.taste.set(user.id, JSON.stringify(skipped));
      return { asked: true, taste: skipped };
    }
    // Picks must be catalogue places Gadaboo knows; anything else is dropped.
    const ids = [...new Set([...body.likes, ...body.dislikes])];
    const known = new Map((await repos.taste.places(ids)).map((p) => [p.id, p]));
    const likes = body.likes.filter((id) => known.has(id));
    const dislikes = body.dislikes.filter((id) => known.has(id) && !likes.includes(id));
    const answers = {
      pace: body.pace,
      tags: [...new Set(body.tags)],
      likes,
      dislikes,
      diet: [...new Set(body.diet)],
      allergies: body.allergies,
      adventurousEating: body.adventurousEating,
      splurge: [...new Set(body.splurge)],
      save: [...new Set(body.save)].filter((s) => !body.splurge.includes(s)),
      tone: body.tone,
    };
    let persona: string;
    let personaBy: Taste["personaBy"];
    if (body.persona) {
      persona = body.persona;
      personaBy = "you";
    } else if (answered(before) && before.personaBy === "gadaboo" && before.persona && personaKey(before) === personaKey(answers)) {
      persona = before.persona;
      personaBy = "gadaboo";
    } else {
      const facts = (id: string) => ({ title: known.get(id)!.title, category: known.get(id)!.category });
      persona = await writePersona(user, { pace: answers.pace, tags: answers.tags, picked: likes.map(facts), passed: dislikes.map(facts), splurge: answers.splurge, save: answers.save });
      personaBy = "gadaboo";
    }
    const taste: Taste = { ...answers, persona, personaBy, skipped: false, updatedAt: nowIso() };
    await repos.taste.set(user.id, JSON.stringify(taste));
    return { asked: true, taste };
  }

  async function pairs(userId: string): Promise<TastePairs> {
    const candidates = await repos.taste.pairCandidates(PAIR_CATEGORIES, PAIR_MAX_RANK);
    const picked = pickPairs(candidates, seedOf(userId));
    if (!picked.length) return { pairs: [] };
    const places = new Map((await repos.taste.places(picked.flatMap((p) => [p.a.id, p.b.id]))).map((p) => [p.id, p]));
    let media: Record<string, MediaItem[]> = {};
    try {
      media = await deps.media.forPlaces([...places.values()]);
    } catch (err) {
      log.warn({ err }, "taste: photos for the quiz couldn't be looked up");
    }
    const side = (c: { id: string; title: string; cityName: string; category: string }) => ({
      id: c.id,
      title: c.title,
      cityName: c.cityName,
      category: c.category,
      photo: firstPhoto(media[c.id]),
    });
    return { pairs: picked.map((p) => ({ question: p.question, a: side(p.a), b: side(p.b) })) };
  }

  /** What everyone on a trip may see of each other's taste. */
  async function members(tripId: string): Promise<MemberTaste[]> {
    return (await tripTastes(repos, tripId)).map(publicTaste);
  }

  /** The trip's quizzes as the recommender reads them: each member's interests and the places they picked. */
  async function forRecommender(tripId: string): Promise<QuizTaste[]> {
    const people = (await tripTastes(repos, tripId)).filter((p): p is PersonTaste & { taste: Taste } => answered(p.taste));
    if (!people.length) return [];
    const places = new Map<string, TastePlaceRow>((await repos.taste.places([...new Set(people.flatMap((p) => p.taste.likes))])).map((p) => [p.id, p]));
    return people.map((p) => ({
      userId: p.id,
      tags: p.taste.tags,
      likes: p.taste.likes.flatMap((id) => {
        const place = places.get(id);
        return place ? [{ id, title: place.title, category: place.category, tags: place.tags }] : [];
      }),
    }));
  }

  return { view, save, pairs, members, forTrip: (tripId: string) => tripTastes(repos, tripId), forRecommender };
}

export function emptyTaste(): Omit<Taste, "updatedAt" | "skipped"> {
  return { pace: null, tags: [], likes: [], dislikes: [], diet: [], allergies: "", adventurousEating: null, splurge: [], save: [], tone: null, persona: null, personaBy: null };
}

export type TasteService = ReturnType<typeof createTasteService>;
