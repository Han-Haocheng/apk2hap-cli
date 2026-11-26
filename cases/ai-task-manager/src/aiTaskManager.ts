/**
 * AiTaskManager 的 TS 转写（L2c）。
 * 对应上游 io.legado.app.domain.usecase.AiTaskManager.kt（闭包 3 文件 / 205 行）。
 *
 * 边界语义（与 golden 的 stub 一致，详见 README 的证据边界）：
 *  1) submit 同步跑完 work（stub 的 launch 是同步派发），因此提交后立刻读到的就是终态快照；
 *  2) CancellationException 被吞掉，不落库、快照停在 running；
 *  3) 快照表用 Map 保存：更新既有 key 不改变插入顺序（对应 Kotlin vit + (key to value) 的 LinkedHashMap 行为），
 *     observeBookTask 因此取"最后插入的匹配项"。
 */

export const STATUS_PENDING = 0;
export const STATUS_RUNNING = 1;
export const STATUS_SUCCESS = 2;
export const STATUS_FAILED = 3;

/** Kotlin AiArtifact 的切片视图：只保留 AiTaskManager 读写的字段（无 contentHash/promptHash/modelProfileId 语义）。 */
export type AiArtifact = {
  id: string;
  taskType: string;
  bookUrl: string;
  chapterIndex: number | null;
  status: number;
  output: string | null;
  errorMessage: string | null;
  updatedAt: number;
};

export type AiTaskSnapshot = {
  id: string;
  taskType: string;
  bookUrl: string;
  chapterIndex: number | null;
  status: number;
  output: string | null;
  reasoning: string;
  toolNames: string[];
  errorMessage: string | null;
};

export type AiTaskReporter = {
  appendContent(text: string): void;
  appendReasoning(text: string): void;
  reportToolCall(name: string): void;
};

export type AiArtifactGateway = {
  upsertArtifact(artifact: AiArtifact): void;
};

/** 对应 kotlinx.coroutines.flow.Flow：本切片只用"读一次当前值"。 */
export type Flow<T> = {
  read(): T;
};

/** 对应 Kotlin Throwable 的两条观察面：localizedMessage 与 javaClass.simpleName。 */
export type TaskFailure = {
  message: string | null;
  name: string;
};

type Job = {
  isActive: boolean;
  cancel(): void;
};

const CANCELLATION: string = "CancellationException";

export function isCancellation(failure: TaskFailure): boolean {
  return failure.name === CANCELLATION;
}

/** 对应 error.localizedMessage ?: error.javaClass.simpleName（空串不等于 null）。 */
function messageOf(failure: TaskFailure): string {
  return failure.message !== null ? failure.message : failure.name;
}

export class AiTaskManager {
  private snapshots: Map<string, AiTaskSnapshot> = new Map<string, AiTaskSnapshot>();
  private jobs: Map<string, Job> = new Map<string, Job>();
  private readonly gateway: AiArtifactGateway;

  constructor(gateway: AiArtifactGateway) {
    this.gateway = gateway;
  }

  observeTask(taskId: string): Flow<AiTaskSnapshot | null> {
    return { read: (): AiTaskSnapshot | null => this.snapshots.get(taskId) ?? null };
  }

  observeBookTask(bookUrl: string, taskType: string, chapterIndex: number | null = null): Flow<AiTaskSnapshot | null> {
    return {
      read: (): AiTaskSnapshot | null => {
        let found: AiTaskSnapshot | null = null;
        for (const snapshot of this.snapshots.values()) {
          const sameBook: boolean = snapshot.bookUrl === bookUrl;
          const sameType: boolean = snapshot.taskType === taskType;
          const sameChapter: boolean = chapterIndex === null || snapshot.chapterIndex === chapterIndex;
          if (sameBook && sameType && sameChapter) {
            found = snapshot;
          }
        }
        return found;
      },
    };
  }

  submit(artifact: AiArtifact, work: (reporter: AiTaskReporter) => string): string {
    const existing: Job | undefined = this.jobs.get(artifact.id);
    if (existing !== undefined && existing.isActive) {
      return artifact.id;
    }
    if (existing !== undefined) {
      existing.cancel();
      this.jobs.delete(artifact.id);
    }
    this.publish(this.toSnapshot(artifact, STATUS_RUNNING));
    const job: Job = {
      isActive: true,
      cancel: (): void => {
        job.isActive = false;
      },
    };
    try {
      this.runJob(artifact, work);
    } catch (error) {
      const failure = error as TaskFailure;
      if (!isCancellation(failure)) {
        throw error;
      }
    }
    job.isActive = false;
    this.jobs.set(artifact.id, job);
    return artifact.id;
  }

  /** 对应 launch 块体：先落 running、再跑 work、按成功/失败落终态，finally 清 jobs。 */
  private runJob(artifact: AiArtifact, work: (reporter: AiTaskReporter) => string): void {
    try {
      this.gateway.upsertArtifact({ ...artifact, status: STATUS_RUNNING, updatedAt: Date.now() });
      try {
        const output: string = work(this.reporter(artifact.id));
        const success: AiArtifact = {
          ...artifact,
          status: STATUS_SUCCESS,
          output: output,
          errorMessage: null,
          updatedAt: Date.now(),
        };
        this.gateway.upsertArtifact(success);
        this.publish(this.withProgress(this.toSnapshot(success, STATUS_SUCCESS), artifact.id));
      } catch (error) {
        const failure = error as TaskFailure;
        if (isCancellation(failure)) {
          throw error;
        }
        const failed: AiArtifact = {
          ...artifact,
          status: STATUS_FAILED,
          errorMessage: messageOf(failure),
          updatedAt: Date.now(),
        };
        this.gateway.upsertArtifact(failed);
        this.publish(this.withProgress(this.toSnapshot(failed, STATUS_FAILED), artifact.id));
      }
    } finally {
      this.jobs.delete(artifact.id);
    }
  }

  private publish(snapshot: AiTaskSnapshot): void {
    this.snapshots.set(snapshot.id, snapshot);
  }

  private toSnapshot(artifact: AiArtifact, status: number): AiTaskSnapshot {
    return {
      id: artifact.id,
      taskType: artifact.taskType,
      bookUrl: artifact.bookUrl,
      chapterIndex: artifact.chapterIndex,
      status: status,
      output: artifact.output,
      reasoning: "",
      toolNames: [],
      errorMessage: artifact.errorMessage,
    };
  }

  /** 对应 withProgress：终态快照继承当前（多为 running）快照里的 reasoning / toolNames。 */
  private withProgress(snapshot: AiTaskSnapshot, taskId: string): AiTaskSnapshot {
    const active: AiTaskSnapshot | undefined = this.snapshots.get(taskId);
    if (active === undefined) {
      return snapshot;
    }
    const toolNames: string[] = [];
    for (const name of active.toolNames) {
      toolNames.push(name);
    }
    return { ...snapshot, reasoning: active.reasoning, toolNames: toolNames };
  }

  private reporter(taskId: string): AiTaskReporter {
    return {
      appendContent: (text: string): void => {
        const current: AiTaskSnapshot | undefined = this.snapshots.get(taskId);
        if (current === undefined) {
          return;
        }
        const output: string = current.output === null ? "" : current.output;
        this.snapshots.set(taskId, { ...current, output: output + text });
      },
      appendReasoning: (text: string): void => {
        const current: AiTaskSnapshot | undefined = this.snapshots.get(taskId);
        if (current === undefined) {
          return;
        }
        this.snapshots.set(taskId, { ...current, reasoning: current.reasoning + text });
      },
      reportToolCall: (name: string): void => {
        const current: AiTaskSnapshot | undefined = this.snapshots.get(taskId);
        if (current === undefined) {
          return;
        }
        const merged: string[] = [];
        for (const existing of current.toolNames) {
          if (merged.indexOf(existing) < 0) {
            merged.push(existing);
          }
        }
        if (merged.indexOf(name) < 0) {
          merged.push(name);
        }
        this.snapshots.set(taskId, { ...current, toolNames: merged });
      },
    };
  }
}
