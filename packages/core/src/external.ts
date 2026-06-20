import { closeSync, existsSync, openSync, readdirSync, readSync, statSync } from 'node:fs';
import path from 'node:path';

export interface ExternalSessionInfo {
  id: string;
  project: string;
  lastTool: string;
  idleSeconds: number;
}

const ACTIVE_WINDOW_MS = 90_000;
const TAIL_BYTES = 16_384;
const MAX_GUESTS = 6;

// Claude Code 把项目路径里的 / 和 . 编码成 -，作为 ~/.claude/projects 下的目录名
export function encodeProjectDir(dir: string): string {
  return dir.replace(/[/.]/g, '-');
}

export function parseTailForTool(tail: string): string {
  const lines = tail.split('\n').filter((line) => line.trim().length > 0).reverse();
  for (const line of lines) {
    try {
      const obj = JSON.parse(line) as { message?: { content?: Array<{ type?: string; name?: string }> } };
      const content = obj.message?.content;
      if (Array.isArray(content)) {
        for (const block of content) {
          if (block.type === 'tool_use' && block.name) return block.name;
        }
      }
    } catch {
      // 被截断的行或非 JSON 行，跳过
    }
  }
  return '';
}

function readTail(file: string, size: number): string {
  const fd = openSync(file, 'r');
  try {
    const length = Math.min(TAIL_BYTES, size);
    const buffer = Buffer.alloc(length);
    readSync(fd, buffer, 0, length, Math.max(0, size - length));
    return buffer.toString('utf8');
  } finally {
    closeSync(fd);
  }
}

export function scanExternalSessions(projectsDir: string, excludedDirs: Set<string>): ExternalSessionInfo[] {
  if (!existsSync(projectsDir)) return [];
  const now = Date.now();
  const result: ExternalSessionInfo[] = [];
  for (const dirent of readdirSync(projectsDir, { withFileTypes: true })) {
    if (!dirent.isDirectory() || excludedDirs.has(dirent.name)) continue;
    const dirPath = path.join(projectsDir, dirent.name);
    let files: string[] = [];
    try {
      files = readdirSync(dirPath).filter((file) => file.endsWith('.jsonl'));
    } catch {
      continue;
    }
    for (const file of files) {
      const full = path.join(dirPath, file);
      let size = 0;
      let mtimeMs = 0;
      try {
        const stat = statSync(full);
        size = stat.size;
        mtimeMs = stat.mtimeMs;
      } catch {
        continue;
      }
      if (now - mtimeMs > ACTIVE_WINDOW_MS || size === 0) continue;
      const segments = dirent.name.split('-').filter(Boolean);
      result.push({
        id: `${dirent.name}/${file}`,
        project: segments[segments.length - 1] ?? dirent.name,
        lastTool: parseTailForTool(readTail(full, size)),
        idleSeconds: Math.round((now - mtimeMs) / 1000),
      });
    }
  }
  return result.sort((a, b) => a.idleSeconds - b.idleSeconds).slice(0, MAX_GUESTS);
}
