import styles from "../chatBubbles.module.scss";
import Image from 'next/image';

type Props = {
  /*what the check is doing now; empty before the first report*/
  step: string
};

/*a bot bubble with the loading animation and the current step, which each new step replaces*/
export default function Progress({ step }: Props) {
  return (
    <div className={styles.chatRow}>
      <Image src={'/assets/logo.png'} alt='veri-fact logo' height={40} width={40} />
      <div className={styles.chatBubbleIn} aria-live="polite">
        <p className={styles.progressCurrent}>
          <Image src={'/assets/loadingCropped.gif'} alt='' height={20} width={20} unoptimized />
          {step ? <span>{step}</span> : null}
        </p>
      </div>
    </div>
  );
}
