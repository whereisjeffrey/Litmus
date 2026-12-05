import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  apiClient,
  walkFilmstripUrl,
  type WalkJob,
  type WalkFinding,
  type WalkFix,
} from "../lib/api-client";

/**
 * Usability walk — the drawer surface for the persona-walk pipeline.
 * Renders the assembled report in PLAYBOOK.md §3 order: the Read, two findings
 * in full, held rows, what's working, journey strip, and one button. Walker
 * quotes stay in the audit trail, never in the copy (voice law V3).
 */

interface WalkSectionProps {
  url: string;
  pageType?: string;
  industry?: string;
}

const POLL_MS = 5000;

function stageCopy(job: WalkJob): { title: string; sub: string } {
  const names = job.personaNames.join(" and ");
  switch (job.stage) {
    case "planning":
      return {
        title: "Working out what your customers come here to do...",
        sub: "We test the task your business actually depends on.",
      };
    case "walking":
      return {
        title: `${names} are on your site right now`,
        sub: job.task
          ? `Their task: ${job.task.split(". ")[0]}.`
          : "They're trying to complete your key task, step by step.",
      };
    case "synthesizing":
      return {
        title: "Reviewing what happened in their sessions...",
        sub: "A UX consultant is reading every step and screenshot.",
      };
    case "reviewing":
      return {
        title: "Verifying findings before you see them...",
        sub: "Anything that doesn't survive scrutiny gets thrown out, not shown.",
      };
  }
}

function elapsedLabel(startedAt: number, now: number): string {
  const s = Math.max(0, Math.round((now - startedAt) / 1000));
  const m = Math.floor(s / 60);
  return m > 0 ? `${m}m ${s % 60}s` : `${s}s`;
}

export default function WalkSection({ url, pageType, industry }: WalkSectionProps) {
  const [job, setJob] = useState<WalkJob | null>(null);
  const [starting, setStarting] = useState(false);
  const [failedToStart, setFailedToStart] = useState(false);
  const [now, setNow] = useState(Date.now());
  const jobIdRef = useRef<string | null>(null);

  const running = job?.status === "running" || starting;

  const handleStart = useCallback(async () => {
    setStarting(true);
    setFailedToStart(false);
    const started = await apiClient.startWalk(url, pageType, industry);
    if (!started) {
      setStarting(false);
      setFailedToStart(true);
      return;
    }
    jobIdRef.current = started.jobId;
    const first = await apiClient.getWalkJob(started.jobId);
    if (first) setJob(first);
    setStarting(false);
  }, [url, pageType, industry]);

  // Poll while running
  useEffect(() => {
    if (!job || job.status !== "running") return;
    const interval = setInterval(async () => {
      const id = jobIdRef.current;
      if (!id) return;
      const next = await apiClient.getWalkJob(id);
      if (next) setJob(next);
    }, POLL_MS);
    return () => clearInterval(interval);
  }, [job]);

  // Elapsed-time ticker
  useEffect(() => {
    if (!running) return;
    const interval = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(interval);
  }, [running]);

  // ── Idle: the pitch ──
  if (!job && !starting) {
    return (
      <div className="rounded-xl border border-surface-200 bg-white p-4">
        <div className="flex items-start gap-3">
          <div className="flex-shrink-0 w-8 h-8 rounded-lg bg-accent-50 flex items-center justify-center">
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" className="text-accent-600">
              <circle cx="5.5" cy="4" r="2" stroke="currentColor" strokeWidth="1.3" />
              <path d="M2 13c0-2 1.5-3.5 3.5-3.5S9 11 9 13" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
              <path d="M10 6.5l1.5 1.5L14.5 5" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </div>
          <div className="flex-1 min-w-0">
            <p className="text-sm font-semibold text-surface-900">
              See real customers try your site
            </p>
            <p className="text-xs text-surface-500 mt-1 leading-relaxed">
              Simulated customers attempt the thing your site exists for — getting a
              quote, checking out, signing up — and narrate every point of friction.
              Findings are verified before they reach you.
            </p>
            {failedToStart && (
              <p className="text-2xs text-danger-500 mt-2">
                Couldn't reach the analysis server. Is it running?
              </p>
            )}
            <button onClick={handleStart} className="btn-primary w-full mt-3">
              Run usability test · 3–6 min
            </button>
          </div>
        </div>
      </div>
    );
  }

  // ── Running: live narration ──
  if (running || (job && job.status === "running")) {
    const copy = job
      ? stageCopy(job)
      : { title: "Setting up the test...", sub: "" };
    return (
      <div className="rounded-xl border border-accent-100 p-4" style={{ backgroundColor: "#ECF8FF" }}>
        <div className="flex items-center gap-2">
          <span className="relative flex h-2.5 w-2.5 flex-shrink-0">
            <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-accent-400 opacity-60" />
            <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-accent-500" />
          </span>
          <p className="text-xs font-semibold text-accent-700">{copy.title}</p>
        </div>
        {copy.sub && (
          <p className="text-2xs text-accent-500 mt-1.5 leading-relaxed pl-[18px]">{copy.sub}</p>
        )}
        <p className="text-2xs text-accent-400 mt-2 pl-[18px]">
          {job ? elapsedLabel(job.startedAt, now) : ""} · usually 3–6 minutes — leave
          this panel open
        </p>
      </div>
    );
  }

  // ── Error ──
  if (job && job.status === "error") {
    return (
      <div className="rounded-xl bg-danger-50 border border-danger-100 p-4">
        <p className="text-sm font-medium text-danger-600">Usability test failed</p>
        <p className="text-xs text-danger-500 mt-1 break-words">{job.error}</p>
        <button onClick={handleStart} className="btn-primary w-full mt-3">
          Try again
        </button>
      </div>
    );
  }

  // ── Done: the report (PLAYBOOK §3 order) ──
  const report = job?.report?.report;
  if (!job || !report) return null;

  return (
    <div className="space-y-3">
      {/* The Read — always first */}
      <div className="rounded-xl border border-surface-200 bg-surface-50 p-3.5">
        <p className="text-xs text-surface-700 leading-relaxed">{report.read}</p>
        {!report.walkedClean && (
          <div className="flex items-center gap-1.5 mt-2.5">
            <span className="text-2xs font-semibold px-2 py-0.5 rounded-full bg-white border border-surface-200 text-surface-600">
              {report.chips.total} moment{report.chips.total !== 1 ? "s" : ""}
            </span>
            <span className="text-2xs font-semibold px-2 py-0.5 rounded-full bg-white border border-surface-200 text-surface-600">
              {report.chips.full} opened below
            </span>
          </div>
        )}
      </div>

      {/* Two findings told in full */}
      {report.full.map((f, index) => (
        <FullFindingCard key={index} finding={f} />
      ))}

      {/* The rest, held: one located sentence + lock */}
      {report.held.length > 0 && (
        <div className="rounded-xl border border-surface-200 bg-white p-3.5 space-y-2">
          {report.held.map((h, i) => (
            <div key={i} className="flex items-start gap-2">
              <span className="flex-shrink-0 text-2xs mt-0.5" aria-label="Held">🔒</span>
              <span className="text-2xs text-surface-600 leading-relaxed">{h.line}</span>
            </div>
          ))}
        </div>
      )}

      {/* What's already working */}
      {report.working.length > 0 && (
        <div className="rounded-xl border border-surface-200 bg-white p-3.5">
          <p className="text-2xs font-semibold text-surface-600 uppercase tracking-wide">
            What&apos;s already working
          </p>
          <div className="mt-1.5 space-y-1.5">
            {report.working.map((s, i) => (
              <div key={i} className="flex items-start gap-2">
                <span className="flex-shrink-0 w-1 h-1 rounded-full bg-accent-400 mt-1.5" />
                <span className="text-2xs text-surface-600">
                  {s.observation} <span className="text-surface-400">· {s.location}</span>
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Journey strip: real counts per stage, contents locked */}
      {!report.walkedClean && (
        <div className="rounded-xl border border-surface-200 bg-white p-3.5">
          <div className="flex items-stretch gap-1">
            {report.journey.stages.map((s) => (
              <div
                key={s.stage}
                className={`flex-1 rounded-md px-1 py-1.5 text-center ${s.count > 0 ? "bg-surface-100" : "bg-surface-50"}`}
              >
                <p className="text-xs font-bold text-surface-800">{s.count}</p>
                <p className="text-2xs text-surface-500 leading-tight">{s.stage}</p>
              </div>
            ))}
          </div>
          {report.journey.teaser && (
            <p className="text-2xs text-surface-500 mt-2">{report.journey.teaser}</p>
          )}
        </div>
      )}

      {/* The only button in the free report */}
      <div className="text-center pt-1 pb-2 space-y-1.5">
        <button className="text-xs font-semibold px-4 py-2 rounded-full bg-surface-900 text-white">
          Keep this report
        </button>
        <div className="flex items-center justify-center gap-3">
          {job.report!.walkRunIds.map((runId, i) => (
            <a
              key={runId}
              href={walkFilmstripUrl(runId)}
              target="_blank"
              rel="noreferrer"
              className="text-2xs font-medium text-accent-600 hover:text-accent-700"
            >
              Watch walk {i + 1} ↗
            </a>
          ))}
        </div>
      </div>
    </div>
  );
}

function costChip(fix: WalkFix): string {
  return [fix.who, fix.effort, fix.dependency].filter(Boolean).join(" · ");
}

/** A full finding: steelman → exhibit → research → fix pair (+ before/after) → cost chips. */
function FullFindingCard({ finding: f }: { finding: WalkFinding }) {
  const ex = f.resolvedExhibit;
  return (
    <div className="rounded-xl border border-surface-200 bg-white p-4 space-y-2.5">
      <p className="text-sm font-semibold text-surface-900 leading-snug">{f.headline}</p>
      <p className="text-xs text-surface-600 leading-relaxed">{f.steelman}</p>
      <p className="text-xs text-surface-700 leading-relaxed">{f.fact}</p>

      {/* Exhibit: their pixels; the image itself arrives with the drawer rebuild */}
      <div className="rounded-lg border border-dashed border-accent-300 bg-accent-50/40 p-2.5">
        {ex.kind === "contradiction" ? (
          <div className="grid grid-cols-2 gap-2">
            {ex.statements.map((st, i) => (
              <div key={i}>
                <p className="text-2xs text-surface-700">&ldquo;{st.text}&rdquo;</p>
                <p className="text-2xs text-surface-400 mt-0.5">{st.location}</p>
              </div>
            ))}
          </div>
        ) : (
          <p className="text-2xs text-surface-700">
            {ex.caption}
            {ex.kind === "counting" && ex.instanceCount ? (
              <span className="ml-1.5 font-semibold text-accent-600">+{ex.instanceCount - 1}</span>
            ) : null}
          </p>
        )}
        <p className="text-2xs text-surface-400 mt-1">
          {f.location.page} · captured {new Date(ex.capturedAt).toLocaleString()}
        </p>
      </div>

      <p className="text-xs text-surface-600 leading-relaxed">{f.businessCost}</p>

      {f.research && (
        <p className="text-2xs text-surface-500">
          {f.research.line}{" "}
          {f.research.url ? (
            <a href={f.research.url} target="_blank" rel="noreferrer" className="text-accent-600">
              {f.research.source} ↗
            </a>
          ) : (
            <span>({f.research.source})</span>
          )}
        </p>
      )}

      <div className="space-y-1.5">
        {(
          [
            ["A", f.fixes.today],
            ["B", f.fixes.proper],
          ] as const
        ).map(([label, fix]) => (
          <div key={label} className="rounded-lg bg-surface-50 p-2.5">
            <p className="text-xs text-surface-700 leading-relaxed">
              <span className="font-semibold">{label} ·</span> {fix.what}
            </p>
            <p className="text-2xs text-surface-500 mt-1">{costChip(fix)}</p>
          </div>
        ))}
      </div>

      {f.beforeAfter && (
        <div className="grid grid-cols-2 gap-2">
          <div>
            <p className="text-2xs text-surface-400">Now</p>
            <p className="text-2xs text-surface-600">{f.beforeAfter.before}</p>
          </div>
          <div>
            <p className="text-2xs text-surface-400">With A</p>
            <p className="text-2xs text-surface-800 font-medium">{f.beforeAfter.after}</p>
          </div>
        </div>
      )}
    </div>
  );
}
