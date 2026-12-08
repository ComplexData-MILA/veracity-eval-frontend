"use client"
import { ScoreDetails as Details, ScoredSource, Subclaim } from "@/app/types";
import styles from "./scoreDetails.module.scss";
import { useTranslations } from "next-intl";

type Props = {
  details: Details;
};

const LABEL_ICONS = { supported: "✓", contradicted: "✕", mixed: "≈", unverified: "?" };
const ROLE_WEIGHTS = { main: 3, detail: 1 };
// The tables below mirror app/core/verdict_scoring.py in the backend
const TIERS = [["official", 4], ["high", 3], ["good", 2], ["limited", 1], ["low", 0], ["unrated", 1]] as const;
const LIMITS = [["all_main_contradicted", 0], ["some_main_contradicted", 30], ["main_unverified", 50], ["detail_contradicted", 70]] as const;
const BANDS = ["scale0to20", "scale21to40", "scale41to60", "scale61to80", "scale81to100"] as const;

function safeUrl(url: string) {
  return /^https?:\/\//i.test(url) ? url : undefined;
}

function domainOf(url: string) {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

export default function ScoreDetails({ details }: Props) {
  const t = useTranslations('scoreDetails');
  const tInfo = useTranslations('scoreInfo');
  const parts = [...details.subclaims].sort((a, b) => ROLE_WEIGHTS[b.role] - ROLE_WEIGHTS[a.role]);
  const mainScores = parts.filter(p => p.role === "main").map(p => `${p.score}`).join(", ");
  const detailScores = parts.filter(p => p.role === "detail").map(p => `${p.score}`).join(", ");
  const band = Math.min(4, Math.max(0, Math.ceil(details.final_score / 20) - 1));

  const sourceList = (title: string, sources: ScoredSource[]) => sources.length === 0 ? null : (
    <div className={styles.sourceList}>
      <p className={styles.sourceListTitle}>{title}</p>
      <ul>
        {sources.map((s, i) => (
          <li key={i}>
            <a href={safeUrl(s.url)} target="_blank" rel="noopener noreferrer">{s.title}</a>
            <span className={styles.muted}> {domainOf(s.url)} · {t(`tier_${s.tier}`)}{s.credibility_score !== null ? ` (${Math.round(s.credibility_score * 100)}%)` : ""} · {t('weight', { weight: s.weight })}</span>
          </li>
        ))}
      </ul>
    </div>
  );

  const card = (p: Subclaim, i: number) => (
    <li key={i} className={styles.card}>
      <div className={styles.cardHeader}>
        <span className={`${styles.badge} ${styles[p.label]}`}><span aria-hidden="true">{LABEL_ICONS[p.label]}</span> {t(`label_${p.label}`)}</span>
        <span className={styles.role}>{t(`role_${p.role}`)}</span>
        <span className={styles.partScore}>{p.score}%</span>
      </div>
      <p className={styles.partText}>{p.text}</p>
      <p>{p.reason}</p>
      {p.supports.length + p.contradicts.length + p.partly.length > 0 ? (
        <details>
          <summary>{t('evidence')}</summary>
          {sourceList(t('supports'), p.supports)}
          {sourceList(t('contradicts'), p.contradicts)}
          {sourceList(t('partly'), p.partly)}
          <p className={styles.formula}>{t('partFormula')}</p>
          <p className={styles.muted}>{t('partFormulaValues', { s: p.support_weight, c: p.contradict_weight, score: p.score })}</p>
          <p className={styles.muted}>{p.weak_contradiction ? `${t('weakContradiction')} ` : ""}{t('domainNote')}</p>
        </details>
      ) : <p className={styles.muted}>{t('noEvidence')}</p>}
    </li>
  );

  return (
    <section className={styles.wrapper}>
      {details.corrected_claim ? (
        <div className={styles.corrected}>
          <h4>{t('correctedClaim')}</h4>
          <p>{details.corrected_claim}</p>
        </div>
      ) : null}
      {/* Closed by default: the verdict text above is the answer, the parts are there for whoever wants them */}
      <details className={styles.parts}>
        <summary>{t('partsToggle', { count: parts.length })}</summary>
        <h4>{t('summaryTitle')}</h4>
        <ol className={styles.summary}>
          {details.subclaims.map((p, i) => (
            <li key={i}>
              {p.text} <span className={`${styles.badge} ${styles[p.label]}`}><span aria-hidden="true">{LABEL_ICONS[p.label]}</span> {t(`label_${p.label}`)} {p.score}%</span>
            </li>
          ))}
        </ol>
        <h4>{parts.length > 1 ? t('partsTitle') : t('partsTitleSingle')}</h4>
        {parts.length === 1 ? <p className={styles.muted}>{t('singlePartNote')}</p> : null}
        <ul className={styles.cards}>{parts.map(card)}</ul>
      </details>
      <details className={styles.how}>
        <summary>{t('howTitle')}</summary>
        <ol>
          <li>{t('stepParts')}</li>
          <li>
            {t('stepAverage')}
            <p className={styles.formula}>{t('averageFormula')}</p>
            <p className={styles.muted}>{t('averageValues', { main: mainScores || "-", detail: detailScores || "-", average: details.average })}</p>
          </li>
          <li>
            {details.limit ? t('stepLimit', { reason: t(`limit_${details.limit}`), value: details.limit_value ?? 0 }) : t('stepNoLimit')}
            <p className={styles.formula}>{t('finalScore', { score: details.final_score })}</p>
          </li>
        </ol>
        <table>
          <caption>{t('verdictTable')}</caption>
          <tbody>{BANDS.map((key, i) => <tr key={key} className={i === band ? styles.current : undefined} aria-current={i === band || undefined}><td>{tInfo(key)}</td></tr>)}</tbody>
        </table>
        <table>
          <caption>{t('limitTable')}</caption>
          <tbody>{LIMITS.map(([key, max]) => <tr key={key} className={key === details.limit ? styles.current : undefined}><td>{t(`limit_${key}`)}</td><td>{max}</td></tr>)}</tbody>
        </table>
        <table>
          <caption>{t('weightTable')}</caption>
          <tbody>{TIERS.map(([key, weight]) => <tr key={key}><td>{t(`tier_${key}`)} {t(`tierRange_${key}`)}</td><td>{weight}</td></tr>)}</tbody>
        </table>
        <p className={styles.muted}>{t('caveat')}</p>
      </details>
    </section>
  );
}
