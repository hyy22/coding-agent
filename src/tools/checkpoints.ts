import { SqliteSaver } from "@langchain/langgraph-checkpoint-sqlite";
import { getConfig } from "../config.js";

let checkpointer: SqliteSaver | undefined;

export const getCheckpointer = (): SqliteSaver => {
  if (!checkpointer) {
    checkpointer = SqliteSaver.fromConnString(getConfig().checkpointDbPath);
  }
  return checkpointer;
};

export const threadConfig = (threadId: string) => ({
  recursionLimit: getConfig().recursionLimit,
  configurable: {
    thread_id: threadId,
  },
});

export const resetThread = async (threadId: string): Promise<void> => {
  await getCheckpointer().deleteThread(threadId);
};
