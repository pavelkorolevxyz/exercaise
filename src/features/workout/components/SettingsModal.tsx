import { Button, Modal, ModalActions, ModalBody, ModalHeader, ModalTitle } from '../../../shared/ui';
import { VoiceSettingsSection } from './VoiceSettingsSection';

interface SettingsModalProps {
  open: boolean;
  onClose: () => void;
}

/** Экран настроек. Звук целиком выключается кнопкой в плеере, здесь только голос. */
export function SettingsModal({ open, onClose }: SettingsModalProps) {
  return (
    <Modal open={open} onClose={onClose}>
      <ModalHeader>
        <ModalTitle>Настройки</ModalTitle>
      </ModalHeader>
      <ModalBody>
        <VoiceSettingsSection />
      </ModalBody>
      <ModalActions>
        <Button onClick={onClose}>Готово</Button>
      </ModalActions>
    </Modal>
  );
}
