import { useToast } from '../toast';

export function Toast() {
  const { msg, n } = useToast();
  if (!msg) return null;
  return (
    <div key={n} className="toast" role="status">
      {msg}
    </div>
  );
}
