// The provider half of a lip sync's SettleIO (lipsync.ts): submitting,
// polling and cleaning up, on the user's own key. index.ts adds the half that
// is the same for every provider (the cut, the copy into storage, the row).

import type { LipsyncProvider, SettleIO } from "./lipsync.ts";
import {
  ProviderError,
  deleteFalOutput,
  deleteHeygenLipsync,
  falResult,
  falStatus,
  heygenLipsync,
  isTransient,
  submitHeygenLipsync,
  submitLipsync,
} from "./providers.ts";

export type ProviderSteps = Pick<SettleIO, "submit" | "status" | "result" | "discard">;

export function providerSteps(provider: LipsyncProvider, apiKey: string): ProviderSteps {
  return provider === "heygen" ? heygenSteps(apiKey) : falSteps(apiKey);
}

function falSteps(falKey: string): ProviderSteps {
  return {
    async submit(videoUrl, audioUrl) {
      const fal = await submitLipsync(falKey, { videoUrl, audioUrl });
      return { fal_request_id: fal.request_id, fal_status_url: fal.status_url, fal_response_url: fal.response_url };
    },
    status: (job) => falStatus(falKey, job.fal_status_url!),
    result: (job) => falResult(falKey, job.fal_response_url!),
    // fal's output is dropped once saved; a failed request has none to drop.
    async discard(job, outcome) {
      if (outcome === "completed") await deleteFalOutput(falKey, job.fal_request_id!);
    },
  };
}

function heygenSteps(heygenKey: string): ProviderSteps {
  return {
    async submit(videoUrl, audioUrl, job) {
      // The job id as idempotency key: a submit whose answer was lost is sent
      // again on the next look and gets the same lip sync back, not a second one.
      const id = await submitHeygenLipsync(heygenKey, { videoUrl, audioUrl, title: job.name, idempotencyKey: job.id });
      return { heygen_lipsync_id: id };
    },
    async status(job) {
      let d;
      try {
        d = await heygenLipsync(heygenKey, job.heygen_lipsync_id!);
      } catch (err) {
        // Gone at HeyGen: let result say so and fail the job. Anything else
        // (429, 5xx, a key that stopped working) is asked again next look.
        if (err instanceof ProviderError && err.status === 404) return "COMPLETED";
        throw err;
      }
      if (d.status === "pending") return "IN_QUEUE";
      if (d.status === "completed" || d.status === "failed") return "COMPLETED";
      return "IN_PROGRESS";
    },
    async result(job) {
      let d;
      try {
        d = await heygenLipsync(heygenKey, job.heygen_lipsync_id!);
      } catch (err) {
        if (err instanceof ProviderError && !isTransient(err.status)) return { error: err.message };
        throw err;
      }
      if (d.status === "completed" && d.video_url?.startsWith("https://")) return { videoUrl: d.video_url };
      if (d.status === "failed") return { error: `HeyGen could not lip-sync this: ${d.failure_message ?? d.failure_code ?? "no reason given"}` };
      return { error: `HeyGen returned no video: ${JSON.stringify(d).slice(0, 500)}` };
    },
    // HeyGen keeps a job and its files until deleted: delete it once the clip
    // is saved here, and when it failed. A delete that fails is reported, not
    // fatal: the user can delete it in their HeyGen account.
    async discard(job, outcome) {
      if (!job.heygen_lipsync_id) return;
      try {
        await deleteHeygenLipsync(heygenKey, job.heygen_lipsync_id);
      } catch (err) {
        const why = err instanceof Error ? err.message : String(err);
        return outcome === "completed"
          ? `The clip is saved here, but deleting HeyGen's copy failed (${why}). Delete it in your HeyGen account.`
          : `Deleting the failed job at HeyGen failed too (${why}). Delete it in your HeyGen account.`;
      }
    },
  };
}
