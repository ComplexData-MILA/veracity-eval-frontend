"use client"
import Link from "next/link";
import styles from "../analysis.module.scss";
import Donut from "./donut";
import ScoreDetails from "./scoreDetails";
import { ScoreDetails as Details } from "@/app/types";
import Image from "next/image";
import { useTranslations } from "next-intl";


type Props = {
  veracityScore: number;
  text: string;
  details?: Details | null;
  setActiveModal: (arg0: number) => void;
};

export default function Score({veracityScore, text, details, setActiveModal}: Props) {
  const t = useTranslations('chatpage');
  const reliability:number = Math.round(veracityScore*100)

  function getShouldYouShare(reliability:number){
    if (reliability>60){
      return t('canShare')
    }
    else {return t('canNotShare')}
  }
  
  function getIsThisReliable(reliability: number) {
    if (reliability<=20){return t('reliabilityLevel1')}
    else if (reliability>20&&reliability<=40){return t('reliabilityLevel2')}
    else if (reliability>40&&reliability<=60){return t('reliabilityLevel3')}
    else if (reliability>60&&reliability<=80){return t('reliabilityLevel4')}
    else {return t('reliabilityLevel5')}
  }

  function getColour(reliability: number) {
    if (reliability>60){return "#0CB950"}
    else {return "#1683FF"}
  }

  const shouldYouShare = getShouldYouShare(reliability);
  const isThisReliable = getIsThisReliable(reliability);
  const textColorConst = getColour(reliability);

  return (
      <section className={styles.score}>
        <div className={styles.scoreHeader}>
          <div>
            <h4 className={styles.heading}>{t('reliabilityScore')}
            <Image src="/assets/infoBw.svg" alt="info" width="18" height="18" 
          style={{cursor:'pointer'}}
          onClick={()=> setActiveModal(100)} />
            </h4>
            <Link href="/how-the-ai-works" className={styles.how} target="_blank" rel="noopener noreferrer">{t('howCalculated')}</Link>
          </div>
        </div>
        {details?.assumptions?.length ? (
          <div className={styles.assumptions}>
            <p>{t('evidenceAssumptions')}</p>
            <ul>{details.assumptions.map((a, i) => <li key={i}>{a}</li>)}</ul>
          </div>
        ) : null}
        <div className={styles.scoreMain} >
          <Donut reliability={reliability} colour={getColour(reliability)} />
          <div className={styles.scoreText}>
            <h2 className={styles.firstHeading} style={{color: textColorConst}}>{isThisReliable}</h2>
            <h2 className={styles.secondHeading}>{shouldYouShare}</h2>
            <p className={styles.reliabilitySummary}>{text}</p>
          </div>
        </div>
        {details ? <ScoreDetails details={details} /> : null}
      </section>
  );
}