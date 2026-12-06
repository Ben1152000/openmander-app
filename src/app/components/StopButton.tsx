import { Square } from 'lucide-react';
import { Button } from './ui/button';

export function StopButton({ disabled, onClick }: { disabled: boolean; onClick: () => void }) {
  return (
    <Button
      type="button"
      variant="outline"
      size="icon"
      className="size-10 max-w-full justify-self-center rounded-md text-red-600 border-red-300 hover:bg-red-50 hover:text-red-700"
      disabled={disabled}
      onClick={onClick}
      aria-label="Stop"
      title="Request stop"
    >
      <Square className="size-4 fill-current" aria-hidden="true" />
    </Button>
  );
}
