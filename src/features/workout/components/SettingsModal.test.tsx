import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { SettingsModal } from './SettingsModal';
import { piperEngine } from '../../../shared/tts';

describe('SettingsModal', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    piperEngine._resetForTesting();
    vi.spyOn(piperEngine, 'refreshCachedVoices').mockResolvedValue([]);
  });

  it('shows only the voice settings', () => {
    render(<SettingsModal open onClose={vi.fn()} />);
    expect(screen.getByText('Настройки')).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: /Озвучка голосом/ })).toBeInTheDocument();
    expect(screen.queryByText('Звук')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Громкость')).not.toBeInTheDocument();
  });

  it('closes with the Done button', () => {
    const onClose = vi.fn();
    render(<SettingsModal open onClose={onClose} />);
    fireEvent.click(screen.getByText('Готово'));
    expect(onClose).toHaveBeenCalled();
  });
});
