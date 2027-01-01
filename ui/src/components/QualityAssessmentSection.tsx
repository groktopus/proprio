import { useEffect, useRef, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  createQualityAssessmentSchema, type Issue, type QualityAssessment, type QualityCriterion,
  type QualityDisposition, type QualityEvidence,
} from "@groktopus/shared";
import { issuesApi } from "../api/issues";
import { ApiError } from "../api/client";
import { MarkdownBody } from "./MarkdownBody";
import { formatDateTime } from "../lib/utils";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Textarea } from "./ui/textarea";

const emptyCriterion: QualityCriterion = { key: "", basis: "requirement", requirement: "", verdict: "inconclusive", reason: "" };
const selectClass = "w-full rounded-md border border-input bg-background p-2";
const dispositions: Record<QualityDisposition, string> = { accepted: "Accepted", rejected: "Rejected", inconclusive: "Inconclusive" };

export function QualityAssessmentSection({ issue, reviewerId }: { issue: Issue; reviewerId: string | null }) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(false);
  const [evidence, setEvidence] = useState<QualityEvidence>({ kind: "document", revisionId: "" });
  const [rubricKey, setRubricKey] = useState("");
  const [rubricVersion, setRubricVersion] = useState("");
  const [disposition, setDisposition] = useState<QualityDisposition>("inconclusive");
  const [criteria, setCriteria] = useState([emptyCriterion]);
  const [correction, setCorrection] = useState<QualityAssessment | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const formHeading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { if (draft) formHeading.current?.focus(); }, [draft]);
  const lastSubmission = useRef<{ payload: string; key: string } | null>(null);
  const client = useQueryClient();
  const key = ["task-quality-assessments", issue.companyId, issue.id, reviewerId] as const;
  const documentKey = ["task-quality-assessment-documents", issue.companyId, issue.id, reviewerId] as const;
  const assessments = useQuery({ queryKey: key, queryFn: () => issuesApi.listQualityAssessments(issue.id), enabled: open });
  const documents = useQuery({ queryKey: documentKey, queryFn: () => issuesApi.listDocuments(issue.id), enabled: open });
  const picked = evidence.kind === "document"
    ? documents.data?.find(document => document.latestRevisionId === evidence.revisionId)
    : undefined;
  const mutation = useMutation({ mutationFn: (payload: Parameters<typeof issuesApi.recordQualityAssessment>[1]) =>
    issuesApi.recordQualityAssessment(issue.id, payload) });

  function start(assessment?: QualityAssessment) {
    setError("");
    setNotice("");
    setCorrection(assessment ?? null);
    setEvidence(assessment?.evidence ?? { kind: "document", revisionId: "" });
    setRubricKey(assessment?.rubricKey ?? "");
    setRubricVersion(assessment?.rubricVersion ?? "");
    setDisposition(assessment?.disposition ?? "inconclusive");
    setCriteria(assessment?.criteria ?? [emptyCriterion]);
    lastSubmission.current = null;
    setDraft(true);
  }

  function updateCriterion(index: number, update: Partial<QualityCriterion>) {
    setCriteria(current => current.map((item, position) => position === index ? { ...item, ...update } : item));
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const input = { evidence, rubricKey, rubricVersion, disposition, criteria, runId: correction?.runId ?? null, supersedesId: correction?.id ?? null };
    const serialized = JSON.stringify(input);
    if (lastSubmission.current?.payload !== serialized) lastSubmission.current = { payload: serialized, key: crypto.randomUUID() };
    const check = createQualityAssessmentSchema.safeParse({ ...input, submissionKey: lastSubmission.current.key });
    if (!check.success) {
      setError(check.error.issues[0]?.message ?? "Check the assessment fields.");
      return;
    }
    setError("");
    try {
      await mutation.mutateAsync(check.data);
      await client.invalidateQueries({ queryKey: key });
      setDraft(false);
      setNotice("Assessment recorded.");
    } catch (failure) {
      const denied = failure instanceof ApiError && [401, 403, 404].includes(failure.status);
      if (denied) {
        setDraft(false);
        setCriteria([emptyCriterion]);
        setEvidence({ kind: "document", revisionId: "" });
        lastSubmission.current = null;
      }
      if (failure instanceof ApiError && [404, 409].includes(failure.status)) {
        void client.invalidateQueries({ queryKey: documentKey });
        void client.invalidateQueries({ queryKey: key });
      }
      setError(failure instanceof Error ? failure.message : "Could not record the assessment. Try again.");
    }
  }

  const rows = assessments.isError ? [] : assessments.data ?? [];
  const currentRevisionIds = new Set(documents.isError ? [] : documents.data?.map(document => document.latestRevisionId));
  const superseded = new Set(rows.map(row => row.supersedesId));
  return (
    <details onToggle={event => setOpen(event.currentTarget.open)}>
      <summary className="cursor-pointer font-medium">Quality assessments</summary>
      {open && <div className="flex flex-col gap-4">
        <div role="status">{notice}</div>
        {(assessments.isError || documents.isError || error) && (
          <p role="alert" className="text-destructive">{error || "Could not load the assessment evidence or history."}</p>
        )}
        {(assessments.isPending || documents.isPending) && <p role="status">Loading quality assessments</p>}
        {documents.data && !documents.isError && documents.data
          .filter(document => !rows.some(row => row.evidence.kind === "document" && row.evidence.revisionId === document.latestRevisionId))
          .map(document => <p key={document.id}>{document.title || document.key} · Revision {document.latestRevisionNumber} · Unreviewed by you</p>)}
        {rows.map(row => (
          <article key={row.id} className="flex min-w-0 flex-col gap-2">
            <p>{dispositions[row.disposition]} · {row.rubricKey} {row.rubricVersion}
              {(superseded.has(row.id) || (row.evidence.kind === "document" && !currentRevisionIds.has(row.evidence.revisionId))) && " · Historical"}
            </p>
            <p className="wrap-anywhere text-muted-foreground">{row.evidenceKey} · {row.reviewerType} {row.reviewerId} · {formatDateTime(row.createdAt)}</p>
            <ul>{row.criteria.map(criterion => <li key={criterion.key}>{criterion.requirement} · {criterion.verdict} · {criterion.reason}</li>)}</ul>
            {!draft && row.reviewerType === "user" && row.reviewerId === reviewerId && !superseded.has(row.id)
              && <Button className="self-start" variant="outline" onClick={() => start(row)}>Correct assessment</Button>}
          </article>
        ))}
        {reviewerId && !draft && assessments.isSuccess && documents.isSuccess
          && <Button className="self-start" variant="outline" onClick={() => start()}>Record assessment</Button>}
        {draft && !assessments.isError && !documents.isError && (
          <form className="flex min-w-0 flex-col gap-4" onSubmit={submit}>
            <h3 ref={formHeading} tabIndex={-1}>{correction ? "Correct assessment" : "Record assessment"}</h3>
            {issue.description && <details><summary>Task brief</summary><MarkdownBody>{issue.description}</MarkdownBody></details>}
            <label>Evidence type
              <select className={selectClass} value={evidence.kind} disabled={!!correction} onChange={event => {
                const kind = event.target.value;
                setEvidence(kind === "artifact" ? { kind, digest: "", reference: "" }
                  : kind === "state" ? { kind, digest: "", reference: "", verification: "" } : { kind: "document", revisionId: "" });
              }}>
                <option value="document">Document revision</option>
                <option value="artifact">Artifact digest</option>
                <option value="state">Independently verified state</option>
              </select>
            </label>
            {evidence.kind === "document" ? <>
              <label>Document revision
                <select className={selectClass} required disabled={!!correction} value={evidence.revisionId}
                  onChange={event => setEvidence({ kind: "document", revisionId: event.target.value })}>
                  <option value="">Select a revision</option>
                  {evidence.revisionId && !picked && <option value={evidence.revisionId}>{evidence.revisionId}</option>}
                  {documents.data?.map(document => <option key={document.id} value={document.latestRevisionId ?? ""}>
                    {document.title || document.key} · Revision {document.latestRevisionNumber}
                  </option>)}
                </select>
              </label>
              {picked && <details open><summary>Revision evidence</summary><MarkdownBody>{picked.body}</MarkdownBody></details>}
            </> : <>
              <label>Evidence reference<Input required value={evidence.reference} maxLength={500}
                onChange={event => setEvidence({ ...evidence, reference: event.target.value })} /></label>
              <label>SHA-256 digest<Input required disabled={!!correction} value={evidence.digest} maxLength={64}
                onChange={event => setEvidence({ ...evidence, digest: event.target.value })} /></label>
              {evidence.kind === "state" && <label>Independent verification<Textarea required maxLength={2_000} value={evidence.verification}
                onChange={event => setEvidence({ ...evidence, verification: event.target.value })} /></label>}
            </>}
            <label>Rubric key<Input required disabled={!!correction} maxLength={80} value={rubricKey} onChange={event => setRubricKey(event.target.value)} /></label>
            <label>Rubric version<Input required disabled={!!correction} maxLength={80} value={rubricVersion} onChange={event => setRubricVersion(event.target.value)} /></label>
            {criteria.map((criterion, index) => (
              <fieldset key={index} className="flex min-w-0 flex-col gap-2">
                <legend>Criterion {index + 1}</legend>
                <label>Criterion key<Input required disabled={!!correction} maxLength={80} value={criterion.key} onChange={event => updateCriterion(index, { key: event.target.value })} /></label>
                <label>Criterion statement<Input required disabled={!!correction} maxLength={500} value={criterion.requirement} onChange={event => updateCriterion(index, { requirement: event.target.value })} /></label>
                <label>Basis<select className={selectClass} disabled={!!correction} value={criterion.basis}
                  onChange={event => updateCriterion(index, { basis: event.target.value as QualityCriterion["basis"] })}>
                  <option value="requirement">Requirement</option><option value="policy">Standing policy</option><option value="preference">Advisory preference</option>
                </select></label>
                <label>Verdict<select className={selectClass} value={criterion.verdict}
                  onChange={event => updateCriterion(index, { verdict: event.target.value as QualityCriterion["verdict"] })}>
                  <option value="met">Met</option><option value="unmet">Unmet</option><option value="inconclusive">Inconclusive</option>
                </select></label>
                <label>Evidence and reason<Textarea required maxLength={2_000} value={criterion.reason}
                  onChange={event => updateCriterion(index, { reason: event.target.value })} /></label>
                {!correction && criteria.length > 1 && <Button className="self-start" type="button" variant="ghost"
                  onClick={() => setCriteria(current => current.filter((_, position) => position !== index))}>Remove criterion</Button>}
              </fieldset>
            ))}
            {!correction && criteria.length < 30 && <Button className="self-start" type="button" variant="outline"
              onClick={() => setCriteria(current => [...current, emptyCriterion])}>Add criterion</Button>}
            <label>Disposition<select className={selectClass} value={disposition}
              onChange={event => setDisposition(event.target.value as QualityDisposition)}>
              {Object.entries(dispositions).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select></label>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Button type="button" variant="ghost" disabled={mutation.isPending} onClick={() => { setDraft(false); setError(""); }}>Cancel</Button>
              <Button type="submit" disabled={mutation.isPending}>{correction ? "Save correction" : "Save assessment"}</Button>
            </div>
          </form>
        )}
      </div>}
    </details>
  );
}
