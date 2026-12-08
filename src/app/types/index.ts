interface Source {
  id: string;
  url: string;
  title: string;
  snippet: string;
  credibility_score: number;
  domain_id?: string;
}

interface Search {
  id: string;
  analysis_id: string;
  prompt: string;
  summary: string;
}

interface AnalysisStreamEvent {
  type: "status" | "content" | "analysis_complete";
  content: string | {
    analysis_id?: string;
    veracity_score?: number;
    confidence_score?: number;
    num_sources?: number;
    source_credibility?: number;
  };
}

interface ScoredSource {
  title: string;
  url: string;
  credibility_score: number | null;
  tier: "official" | "high" | "good" | "limited" | "low" | "unrated";
  weight: number;
}

interface Subclaim {
  text: string;
  role: "main" | "detail";
  reason: string;
  score: number;
  label: "supported" | "contradicted" | "mixed" | "unverified";
  support_weight: number;
  contradict_weight: number;
  weak_contradiction: boolean;
  supports: ScoredSource[];
  contradicts: ScoredSource[];
  partly: ScoredSource[];
}

interface ScoreDetails {
  subclaims: Subclaim[];
  average: number;
  limit: "all_main_contradicted" | "some_main_contradicted" | "main_unverified" | "detail_contradicted" | null;
  limit_value: number | null;
  final_score: number;
  corrected_claim: string | null;
  /*context the verdict step took from the sources, and other readings of the claim it offers to check*/
  assumptions?: string[];
  alternatives?: { question: string; claim: string }[];
  sources: { average: number | null; rated: number; total: number };
}

interface FinalAnalysis {
  id: string;
  veracity_score: number;
  confidence_score: number;
  analysis_text: string;
  status: string;
  score_details?: ScoreDetails | null;
}

interface StreamingMessage {
  id: string;
  sender: 'user' | 'bot';
  content: string;
  isStreaming?: boolean;
  streamedContent?: string;
}

  export type {ScoreDetails, ScoredSource, Subclaim, Source, Search, FinalAnalysis, AnalysisStreamEvent, StreamingMessage}