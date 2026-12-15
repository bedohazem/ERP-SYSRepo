import { getExecutionTimeParts } from '../utils/store-time-display';

export default function RecordExecutionTime({
  value,
  label = 'وقت التنفيذ',
}: {
  value?: string | null;
  label?: string;
}) {
  const parts = getExecutionTimeParts(value);

  return (
    <div className="record-execution-time" title={parts.utc}>
      <span className="record-execution-label">{label}</span>

      <bdi dir="ltr" className="record-execution-date">
        {parts.date}
      </bdi>

      <bdi dir="ltr" className="record-execution-clock">
        {parts.time}
      </bdi>
    </div>
  );
}
