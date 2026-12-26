import * as Lark from '@larksuiteoapi/node-sdk';
import type { ArtifactDoc, DocType, FeishuSyncRecord, Requirement } from '@agent-sdlc/shared';
import { ENV_CONFIG } from '../config.js';
import type { SdlcRepository } from '../db/repository.js';
import { eventBus } from '../events/eventBus.js';

export interface FeishuTextElement {
  text_run: {
    content: string;
    text_element_style?: {
      bold?: boolean;
      inline_code?: boolean;
    };
  };
}

export interface FeishuDocxBlock {
  block_type: number;
  text?: { elements: FeishuTextElement[] };
  heading1?: { elements: FeishuTextElement[] };
  heading2?: { elements: FeishuTextElement[] };
  heading3?: { elements: FeishuTextElement[] };
  bullet?: { elements: FeishuTextElement[] };
  ordered?: { elements: FeishuTextElement[] };
  code?: { elements: FeishuTextElement[]; style?: { language?: number } };
  quote?: { elements: FeishuTextElement[] };
  divider?: Record<string, never>;
}

const MAX_TEXT_CHUNK = 1800;

function parseInlineElements(text: string): FeishuTextElement[] {
  const elements: FeishuTextElement[] = [];
  const pattern = /(\*\*[^*]+\*\*|`[^`]+`)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) {
      elements.push({ text_run: { content: text.slice(lastIndex, match.index) } });
    }
    const token = match[0];
    if (token.startsWith('**') && token.endsWith('**')) {
      elements.push({
        text_run: {
          content: token.slice(2, -2),
          text_element_style: { bold: true },
        },
      });
    } else if (token.startsWith('`') && token.endsWith('`')) {
      elements.push({
        text_run: {
          content: token.slice(1, -1),
          text_element_style: { inline_code: true },
        },
      });
    }
    lastIndex = pattern.lastIndex;
  }

  if (lastIndex < text.length) {
    elements.push({ text_run: { content: text.slice(lastIndex) } });
  }
  if (elements.length === 0) {
    elements.push({ text_run: { content: ' ' } });
  }
  return elements;
}

function chunkText(text: string): string[] {
  if (text.length <= MAX_TEXT_CHUNK) return [text];
  const chunks: string[] = [];
  for (let i = 0; i < text.length; i += MAX_TEXT_CHUNK) {
    chunks.push(text.slice(i, i + MAX_TEXT_CHUNK));
  }
  return chunks;
}

/**
 * Pure converter: Markdown -> Feishu Docx v1 Block payloads.
 * Block type IDs per Feishu Docx specification:
 * 2=text, 3=heading1, 4=heading2, 5=heading3, 12=bullet, 13=ordered, 14=code, 15=quote, 22=divider
 */
export function markdownToFeishuBlocks(markdown: string): FeishuDocxBlock[] {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const blocks: FeishuDocxBlock[] = [];
  let inCodeBlock = false;
  let codeLines: string[] = [];

  const flushCode = () => {
    const joined = codeLines.join('\n') || ' ';
    for (const part of chunkText(joined)) {
      blocks.push({
        block_type: 14,
        code: {
          elements: [{ text_run: { content: part } }],
        },
      });
    }
    codeLines = [];
  };

  for (const rawLine of lines) {
    const line = rawLine.trimEnd();
    if (line.trim().startsWith('```')) {
      if (inCodeBlock) {
        flushCode();
        inCodeBlock = false;
      } else {
        inCodeBlock = true;
        codeLines = [];
      }
      continue;
    }

    if (inCodeBlock) {
      codeLines.push(rawLine);
      continue;
    }

    const trimmed = line.trim();
    if (!trimmed) continue;

    if (/^[-*_]{3,}$/.test(trimmed)) {
      blocks.push({ block_type: 22, divider: {} });
    } else if (trimmed.startsWith('### ')) {
      blocks.push({
        block_type: 5,
        heading3: { elements: parseInlineElements(trimmed.slice(4).trim()) },
      });
    } else if (trimmed.startsWith('## ')) {
      blocks.push({
        block_type: 4,
        heading2: { elements: parseInlineElements(trimmed.slice(3).trim()) },
      });
    } else if (trimmed.startsWith('# ')) {
      blocks.push({
        block_type: 3,
        heading1: { elements: parseInlineElements(trimmed.slice(2).trim()) },
      });
    } else if (/^[-*+]\s+/.test(trimmed)) {
      blocks.push({
        block_type: 12,
        bullet: { elements: parseInlineElements(trimmed.replace(/^[-*+]\s+/, '')) },
      });
    } else if (/^\d+\.\s+/.test(trimmed)) {
      blocks.push({
        block_type: 13,
        ordered: { elements: parseInlineElements(trimmed.replace(/^\d+\.\s+/, '')) },
      });
    } else if (trimmed.startsWith('> ')) {
      blocks.push({
        block_type: 15,
        quote: { elements: parseInlineElements(trimmed.slice(2).trim()) },
      });
    } else {
      for (const part of chunkText(trimmed)) {
        blocks.push({
          block_type: 2,
          text: { elements: parseInlineElements(part) },
        });
      }
    }
  }

  if (inCodeBlock) {
    flushCode();
  }

  return blocks;
}

const SYNC_DOC_TYPES = new Set<DocType>(['PRD', 'RFC', 'DESIGN_REVIEW', 'CODE_REVIEW', 'ACCEPTANCE', 'ADR']);

export class FeishuDocSyncService {
  private client: Lark.Client | null = null;

  constructor(
    private readonly repo: SdlcRepository,
    options?: { disableLiveClient?: boolean },
  ) {
    if (!options?.disableLiveClient && this.isConfigured()) {
      this.client = new Lark.Client({
        appId: ENV_CONFIG.feishuAppId,
        appSecret: ENV_CONFIG.feishuAppSecret,
        appType: Lark.AppType.SelfBuild,
        domain: Lark.Domain.Feishu,
      });
    }
  }

  isConfigured(): boolean {
    return Boolean(ENV_CONFIG.feishuAppId && ENV_CONFIG.feishuAppSecret);
  }

  async syncArtifactToFeishu(req: Requirement, artifact: ArtifactDoc): Promise<FeishuSyncRecord> {
    const blocks = markdownToFeishuBlocks(artifact.content);
    const useWiki = Boolean(ENV_CONFIG.feishuWikiSpaceId);
    const targetType = useWiki ? 'wiki' : 'docx';

    if (!this.client) {
      const record = this.repo.recordFeishuSync({
        requirementId: req.id,
        artifactId: artifact.id,
        docType: artifact.docType,
        title: artifact.title,
        targetType,
        status: 'PENDING_CONFIG',
        blocksCount: blocks.length,
        errorMessage: '未配置 FEISHU_APP_ID / FEISHU_APP_SECRET，已完成 Docx Block 预解析，配置凭据后可一键写入飞书云文档/知识库。',
      });
      eventBus.emitEvent({ type: 'feishu:synced', requirementId: req.id, record });
      return record;
    }

    try {
      let documentId = '';
      let docUrl = '';

      if (useWiki && ENV_CONFIG.feishuWikiSpaceId) {
        const wikiRes = await this.client.wiki.spaceNode.create({
          path: { space_id: ENV_CONFIG.feishuWikiSpaceId },
          data: {
            obj_type: 'docx',
            node_type: 'origin',
            title: artifact.title,
            ...(ENV_CONFIG.feishuWikiParentNodeToken
              ? { parent_node_token: ENV_CONFIG.feishuWikiParentNodeToken }
              : {}),
          },
        });
        documentId = wikiRes.data?.node?.obj_token || '';
        const nodeToken = wikiRes.data?.node?.node_token || '';
        docUrl = nodeToken ? `https://feishu.cn/wiki/${nodeToken}` : `https://feishu.cn/docx/${documentId}`;
      } else {
        const createRes = await this.client.docx.document.create({
          data: {
            title: artifact.title,
            ...(ENV_CONFIG.feishuDocFolderToken
              ? { folder_token: ENV_CONFIG.feishuDocFolderToken }
              : {}),
          },
        });
        documentId = createRes.data?.document?.document_id || '';
        docUrl = documentId ? `https://feishu.cn/docx/${documentId}` : '';
      }

      if (!documentId) {
        throw new Error('飞书 API 未返回 document_id');
      }

      // Feishu Docx API accepts up to 50 children per create call
      const batchSize = 50;
      for (let i = 0; i < blocks.length; i += batchSize) {
        const slice = blocks.slice(i, i + batchSize);
        await this.client.docx.documentBlockChildren.create({
          path: { document_id: documentId, block_id: documentId },
          data: {
            children: slice as Array<{ block_type: number }>,
          },
        });
      }

      this.repo.updateArtifactFeishuInfo(artifact.id, docUrl, documentId);
      const record = this.repo.recordFeishuSync({
        requirementId: req.id,
        artifactId: artifact.id,
        docType: artifact.docType,
        title: artifact.title,
        targetType,
        status: 'SYNCED',
        blocksCount: blocks.length,
        feishuDocUrl: docUrl,
        feishuToken: documentId,
      });
      eventBus.emitEvent({ type: 'feishu:synced', requirementId: req.id, record });
      return record;
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : String(err);
      const msg =
        rawMsg.includes('21001') || rawMsg.includes('platform policy')
          ? '飞书平台策略拦截 (21001)：当前账号/租户无法签发 tenant_access_token，请切换到企业认证租户下的自建应用后再重试同步。'
          : rawMsg;
      const record = this.repo.recordFeishuSync({
        requirementId: req.id,
        artifactId: artifact.id,
        docType: artifact.docType,
        title: artifact.title,
        targetType,
        status: 'FAILED',
        blocksCount: blocks.length,
        errorMessage: msg,
      });
      eventBus.emitEvent({ type: 'feishu:synced', requirementId: req.id, record });
      return record;
    }
  }

  async syncRequirementDocs(requirementId: string): Promise<FeishuSyncRecord[]> {
    const req = this.repo.getRequirement(requirementId);
    if (!req) throw new Error(`Requirement not found: ${requirementId}`);
    const artifacts = this.repo.listArtifacts(requirementId).filter((a) => SYNC_DOC_TYPES.has(a.docType));
    const results: FeishuSyncRecord[] = [];
    for (const art of artifacts) {
      results.push(await this.syncArtifactToFeishu(req, art));
    }
    return results;
  }
}
