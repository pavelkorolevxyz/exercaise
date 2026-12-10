import { useEffect, useRef, useState } from 'react';
import { Loader2, RotateCcw } from 'lucide-react';
import { Button } from '../../../shared/ui';
import { piperEngine, useVoiceEngine } from '../../../shared/tts';
import styles from './VoiceSettingsSection.module.css';

const RATE_MIN = 0.8;
const RATE_MAX = 1.3;
const RATE_STEP = 0.05;
/** Голос перестраивается под новую скорость, когда ползунок постоял столько миллисекунд. */
const RATE_COMMIT_DELAY_MS = 400;

/** 1 → «1.0», 1.05 → «1.05», 1.2 → «1.2» */
function formatRate(rate: number): string {
  return rate.toFixed(2).replace(/0$/, '');
}

/** Озвучка голосом: включить (модель скачается сама) и скорость речи. */
export function VoiceSettingsSection() {
  const { settings, status, downloadProgress, error } = useVoiceEngine();
  const [draftRate, setDraftRate] = useState<number | null>(null);
  const shownRate = draftRate ?? settings.rate;
  const pendingRate = useRef<number | null>(null);

  useEffect(() => {
    pendingRate.current = draftRate;
    if (draftRate === null) return;
    const timer = setTimeout(() => {
      pendingRate.current = null;
      piperEngine.updateSettings({ rate: draftRate });
      setDraftRate(null);
      // Пример фразы на новой скорости, чтобы разницу было слышно сразу
      void piperEngine.testVoice();
    }, RATE_COMMIT_DELAY_MS);
    return () => clearTimeout(timer);
  }, [draftRate]);

  // Окно закрыли, не дождавшись паузы: всё равно сохраняем выбранную скорость
  useEffect(
    () => () => {
      if (pendingRate.current !== null) piperEngine.updateSettings({ rate: pendingRate.current });
    },
    [],
  );

  const handleToggleEnabled = () => {
    piperEngine.warmupAudio();
    piperEngine.updateSettings({ enabled: !settings.enabled });
  };

  const handleRetry = () => {
    piperEngine.warmupAudio();
    void piperEngine.ensureReady();
  };

  return (
    <div className={styles.content}>
      <button
        type="button"
        role="switch"
        aria-checked={settings.enabled}
        className={`${styles.toggleRow} ${settings.enabled ? styles.toggleRowActive : ''}`}
        onClick={handleToggleEnabled}
      >
        <div className={styles.toggleInfo}>
          <span className={styles.toggleTitle}>Озвучка голосом</span>
          <span className={styles.toggleDesc}>
            Называет упражнения и командует. Скачивается один раз, около 60 МБ.
          </span>
        </div>
        <span className={`${styles.switchTrack} ${settings.enabled ? styles.switchTrackOn : ''}`}>
          <span className={styles.switchThumb} />
        </span>
      </button>

      {settings.enabled && (
        <>
          <div className={`${styles.statusBox} ${status === 'error' ? styles.statusBoxError : ''}`}>
            {status === 'downloading' && (
              <>
                <span className={styles.statusText}>
                  <Loader2 size={15} className={styles.spin} />
                  Скачиваем голос… {downloadProgress}%
                </span>
                <div className={styles.progressTrack}>
                  <div
                    className={styles.progressFill}
                    style={{ width: `${Math.max(4, downloadProgress)}%` }}
                  />
                </div>
              </>
            )}

            {(status === 'loading' || status === 'idle') && (
              <span className={styles.statusText}>
                <Loader2 size={15} className={styles.spin} />
                Готовим голос…
              </span>
            )}

            {status === 'ready' && (
              <span className={styles.statusText}>
                <span className={styles.statusDot} />
                Голос скачан и работает офлайн
              </span>
            )}

            {status === 'error' && (
              <div className={styles.statusRow}>
                <span className={styles.statusText}>
                  <span className={`${styles.statusDot} ${styles.statusDotError}`} />
                  {error ?? 'Не удалось скачать голос'}
                </span>
                <Button variant="secondary" size="sm" onClick={handleRetry}>
                  <RotateCcw size={14} /> Повторить
                </Button>
              </div>
            )}
          </div>

          <div className={styles.rate}>
            <span className={styles.sectionLabel}>Скорость речи</span>
            <input
              type="range"
              aria-label="Скорость речи"
              min={RATE_MIN}
              max={RATE_MAX}
              step={RATE_STEP}
              value={shownRate}
              onChange={(e) => setDraftRate(Number(e.target.value))}
            />
            <span className={styles.rateValue}>{formatRate(shownRate)}×</span>
          </div>
        </>
      )}
    </div>
  );
}
