import { useNavigate } from 'react-router-dom';
import styles from './Quiz.module.css';

/** Goes back to the previous page (e.g. host screen ↔ setup); /sitater if the quiz was opened directly. */
export function BackButton() {
  const navigate = useNavigate();
  const canGoBack = typeof window !== 'undefined' && (window.history.state?.idx ?? 0) > 0;
  return (
    <button
      type="button"
      className={`${styles.btnSecondary} ${styles.btnSmall}`}
      onClick={() => (canGoBack ? navigate(-1) : navigate('/sitater'))}
    >
      ← Tilbake
    </button>
  );
}
