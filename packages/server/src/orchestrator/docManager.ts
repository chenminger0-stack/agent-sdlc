import fs from 'node:fs';
import path from 'node:path';
import type { ArtifactDoc, DocType, Requirement } from '@agent-sdlc/shared';
import type { SdlcRepository } from '../db/repository.js';
import { eventBus } from '../events/eventBus.js';
import { readRepoDoc, writeRepoDoc } from '../git/worktree.js';
import { slugifyRequirement } from '../runners/mockRunner.js';

export const AGENTS_SECTION_HEADER = '## 沉淀规范 (Agent-SDLC)';

export function getRequirementDocPath(reqCode: string, docType: DocType): string {
  const base = `docs/requirements/${reqCode}`;
  switch (docType) {
    case 'PRD':
      return `${base}/01-prd.md`;
    case 'RFC':
      return `${base}/02-rfc.md`;
    case 'DESIGN_REVIEW':
      return `${base}/03-review.md`;
    case 'CODE_REVIEW':
      return `${base}/04-cr.md`;
    case 'ACCEPTANCE':
      return `${base}/05-acceptance.md`;
    case 'AGENTS_MD':
      return 'AGENTS.md';
    case 'ADR':
      return `docs/adr/ADR-${reqCode}.md`;
    case 'OPENSPEC_PROPOSAL':
      return `openspec/changes/${reqCode.toLowerCase()}/proposal.md`;
    case 'OPENSPEC_SPEC':
      return `openspec/changes/${reqCode.toLowerCase()}/specs/${reqCode.toLowerCase()}/spec.md`;
    case 'OPENSPEC_DESIGN':
      return `openspec/changes/${reqCode.toLowerCase()}/design.md`;
    case 'OPENSPEC_TASKS':
      return `openspec/changes/${reqCode.toLowerCase()}/tasks.md`;
  }
}

export class DocManager {
  constructor(private readonly repo: SdlcRepository) {}

  saveDoc(params: {
    requirement: Requirement;
    targetCwd: string;
    docType: DocType;
    title: string;
    content: string;
    relativePath?: string;
  }): ArtifactDoc {
    const relPath = params.relativePath || getRequirementDocPath(params.requirement.code, params.docType);
    writeRepoDoc(params.targetCwd, relPath, params.content);
    const artifact = this.repo.upsertArtifact({
      requirementId: params.requirement.id,
      docType: params.docType,
      title: params.title,
      relativePath: relPath,
      content: params.content,
    });
    eventBus.emitEvent({
      type: 'artifact:saved',
      requirementId: params.requirement.id,
      artifact,
    });
    return artifact;
  }

  getLatestContent(requirementId: string, docType: DocType, targetCwd?: string, reqCode?: string): string {
    const artifacts = this.repo.listArtifacts(requirementId);
    const found = artifacts.find((a) => a.docType === docType);
    if (found) return found.content;
    if (targetCwd && reqCode) {
      const fromDisk = readRepoDoc(targetCwd, getRequirementDocPath(reqCode, docType));
      if (fromDisk) return fromDisk;
    }
    return '';
  }

  nextAdrRelativePath(targetCwd: string, req: Requirement): string {
    const adrDir = path.join(targetCwd, 'docs', 'adr');
    fs.mkdirSync(adrDir, { recursive: true });
    const entries = fs.readdirSync(adrDir).filter((f) => /^ADR-\d+/.test(f));
    let maxSeq = 0;
    for (const f of entries) {
      const m = f.match(/^ADR-(\d+)/);
      if (m) {
        const n = Number.parseInt(m[1], 10);
        if (n > maxSeq) maxSeq = n;
      }
    }
    const seq = String(maxSeq + 1).padStart(4, '0');
    const slug = slugifyRequirement(req.code, req.title);
    return `docs/adr/ADR-${seq}-${slug}.md`;
  }

  upsertAgentsMdRules(req: Requirement, targetCwd: string, rulesBlock: string): ArtifactDoc {
    const existing = readRepoDoc(targetCwd, 'AGENTS.md') ?? '# AGENTS.md\n';
    const trimmedRules = rulesBlock.trim();
    if (!trimmedRules) {
      return this.saveDoc({
        requirement: req,
        targetCwd,
        docType: 'AGENTS_MD',
        title: 'AGENTS.md 工程规范',
        relativePath: 'AGENTS.md',
        content: existing,
      });
    }

    // Idempotent append by requirement code marker
    const alreadyHasReq = existing.includes(`[${req.code}]`);
    let nextContent = existing;

    if (!alreadyHasReq) {
      if (existing.includes(AGENTS_SECTION_HEADER)) {
        const prefix = existing.endsWith('\n') ? '' : '\n';
        nextContent = `${existing}${prefix}${trimmedRules}\n`;
      } else {
        const prefix = existing.endsWith('\n') ? '\n' : '\n\n';
        nextContent = `${existing}${prefix}${AGENTS_SECTION_HEADER}\n\n${trimmedRules}\n`;
      }
    }

    return this.saveDoc({
      requirement: req,
      targetCwd,
      docType: 'AGENTS_MD',
      title: 'AGENTS.md 工程规范',
      relativePath: 'AGENTS.md',
      content: nextContent,
    });
  }
}
