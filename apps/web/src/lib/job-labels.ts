/** Plain names of the job types, the same in every screen. */
export const JOB_LABELS: Record<string, string> = {
  PARSE_NOTE: "Reading note",
  CLASSIFY_NOTE: "Classifying note",
  ASSIMILATE_NOTE: "Assimilating concepts",
  EXTRACT_CONCEPTS: "Extracting concepts",
  EXTRACT_ENTITIES: "Extracting entities",
  DETECT_TOPICS: "Detecting topics",
  EXTRACT_CONTEXT: "Detecting context",
  GENERATE_EMBEDDING: "Indexing note for search",
  FIND_CONNECTIONS: "Finding connections",
  GENERATE_INFERRED_CONNECTIONS: "Inferring connections",
  REASON_GRAPH_CONNECTION: "Explaining a connection",
  GENERATE_INSIGHTS: "Generating insights",
  GENERATE_GRAPH_INSIGHTS: "Generating graph insights",
  CREATE_NOTE_FROM_INSIGHT: "Writing a note from an insight",
  EXPAND_KNOWLEDGE_GRAPH: "Expanding the graph",
  EXPAND_CONCEPT_TO_NOTE: "Expanding concept into a note",
  ENRICH_GRAPH_NODE: "Describing a graph node",
  GENERATE_NODE_SUMMARY: "Summarizing a graph node",
  UPDATE_GRAPH_CLUSTERS: "Grouping the graph",
  UPDATE_GRAPH_STATS: "Updating graph statistics",
  GENERATE_NOTE_TITLE: "Choosing a title",
  PROCESS_ATTACHMENT: "Reading attachment",
  ORGANIZE_VAULT: "Organizing the vault",
  JUDGE_ARTIFACT: "Checking the evidence",
  RESEARCH_GRAPH: "Researching the graph",
  VALIDATE_GRAPH_NODE_WITH_WEB: "Comparing with web sources",
  HIPP_INDEX: "Updating long-term memory",
  HIPP_DELETE: "Cleaning long-term memory",
  HIPP_RECONCILE: "Checking long-term memory",
  HIPP_REBUILD: "Rebuilding long-term memory",
  SYNC_HIPPORAG_GRAPH: "Syncing memory with the graph",
};

export function jobLabel(type: string): string {
  if (JOB_LABELS[type]) return JOB_LABELS[type];
  const words = type.replaceAll("_", " ").toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}
