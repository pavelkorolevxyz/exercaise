import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { VoiceSettingsSection } from './VoiceSettingsSection';
import {
  DEFAULT_VOICE_SETTINGS,
  piperEngine,
  type VoiceEngineSnapshot,
} from '../../../shared/tts';

let mockSnapshot: VoiceEngineSnapshot;

vi.mock('../../../shared/tts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../shared/tts')>();
  return {
    ...actual,
    useVoiceEngine: () => mockSnapshot,
  };
});

function makeSnapshot(overrides: Partial<VoiceEngineSnapshot> = {}): VoiceEngineSnapshot {
  return {
    settings: { ...DEFAULT_VOICE_SETTINGS, ...(overrides.settings ?? {}) },
    status: overrides.status ?? 'idle',
    downloadProgress: overrides.downloadProgress ?? 0,
    error: overrides.error ?? null,
    cachedVoices: overrides.cachedVoices ?? [],
    prefetchStatus: overrides.prefetchStatus ?? null,
    preparingSpeech: overrides.preparingSpeech ?? false,
  };
}

describe('VoiceSettingsSection', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    mockSnapshot = makeSnapshot();
    vi.spyOn(piperEngine, 'refreshCachedVoices').mockResolvedValue([]);
    vi.spyOn(piperEngine, 'updateSettings').mockImplementation(() => {});
    vi.spyOn(piperEngine, 'warmupAudio').mockImplementation(() => {});
    vi.spyOn(piperEngine, 'ensureReady').mockResolvedValue(true);
    vi.spyOn(piperEngine, 'testVoice').mockResolvedValue(true);
  });

  it('shows just the switch while voice is off', () => {
    render(<VoiceSettingsSection />);

    expect(screen.getByRole('switch', { name: /Озвучка голосом/ })).toHaveAttribute('aria-checked', 'false');
    expect(screen.queryByLabelText('Скорость речи')).not.toBeInTheDocument();
    // Extra knobs are gone for good
    expect(screen.queryByText('Ирина')).not.toBeInTheDocument();
    expect(screen.queryByText('Проверить')).not.toBeInTheDocument();
    expect(screen.queryByText('Очистить кэш')).not.toBeInTheDocument();
    expect(screen.queryByText('Что озвучивать')).not.toBeInTheDocument();
  });

  it('turning voice on starts the download', () => {
    render(<VoiceSettingsSection />);

    fireEvent.click(screen.getByRole('switch', { name: /Озвучка голосом/ }));

    expect(piperEngine.warmupAudio).toHaveBeenCalled();
    expect(piperEngine.updateSettings).toHaveBeenCalledWith({ enabled: true });
  });

  it('shows download progress when downloading', () => {
    mockSnapshot = makeSnapshot({
      settings: { ...DEFAULT_VOICE_SETTINGS, enabled: true },
      status: 'downloading',
      downloadProgress: 42,
    });

    render(<VoiceSettingsSection />);

    expect(screen.getByText(/Скачиваем голос… 42%/)).toBeInTheDocument();
  });

  it('says the voice is ready', () => {
    mockSnapshot = makeSnapshot({
      settings: { ...DEFAULT_VOICE_SETTINGS, enabled: true },
      status: 'ready',
    });

    render(<VoiceSettingsSection />);

    expect(screen.getByText('Голос скачан и работает офлайн')).toBeInTheDocument();
  });

  it('shows error status with retry button', () => {
    mockSnapshot = makeSnapshot({
      settings: { ...DEFAULT_VOICE_SETTINGS, enabled: true },
      status: 'error',
      error: 'Нет сети',
    });

    render(<VoiceSettingsSection />);

    expect(screen.getByText('Нет сети')).toBeInTheDocument();
    fireEvent.click(screen.getByText('Повторить'));
    expect(piperEngine.ensureReady).toHaveBeenCalledTimes(1);
  });

  it('changes speech rate with a slider', () => {
    mockSnapshot = makeSnapshot({
      settings: { ...DEFAULT_VOICE_SETTINGS, enabled: true, rate: 1 },
      status: 'ready',
    });

    render(<VoiceSettingsSection />);

    const slider = screen.getByLabelText('Скорость речи');
    expect(slider).toHaveAttribute('type', 'range');
    expect(screen.getByText('1.0×')).toBeInTheDocument();

    vi.useFakeTimers();
    try {
      fireEvent.change(slider, { target: { value: '1.1' } });
      fireEvent.change(slider, { target: { value: '1.2' } });
      // Число обновляется сразу, а голос перестраивается, только когда ползунок остановился
      expect(screen.getByText('1.2×')).toBeInTheDocument();
      expect(piperEngine.updateSettings).not.toHaveBeenCalled();

      act(() => {
        vi.advanceTimersByTime(500);
      });
      expect(piperEngine.updateSettings).toHaveBeenCalledTimes(1);
      expect(piperEngine.updateSettings).toHaveBeenCalledWith({ rate: 1.2 });
      // Сразу даём услышать новую скорость
      expect(piperEngine.testVoice).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the new rate when settings are closed right after moving the slider', () => {
    mockSnapshot = makeSnapshot({
      settings: { ...DEFAULT_VOICE_SETTINGS, enabled: true, rate: 1 },
      status: 'ready',
    });
    const { unmount } = render(<VoiceSettingsSection />);
    fireEvent.change(screen.getByLabelText('Скорость речи'), { target: { value: '0.9' } });
    unmount();
    expect(piperEngine.updateSettings).toHaveBeenCalledWith({ rate: 0.9 });
  });
});
