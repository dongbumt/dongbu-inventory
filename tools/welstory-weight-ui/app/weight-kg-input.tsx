import { useEffect, useState } from "react";

export function WeightKgInput({
  value,
  onChange,
  label,
}: {
  value: number | null;
  onChange: (value: number | null) => void;
  label?: string;
}) {
  const [text, setText] = useState(value === null ? "" : value.toFixed(2));
  const [focused, setFocused] = useState(false);
  useEffect(() => {
    if (!focused) setText(value === null ? "" : value.toFixed(2));
  }, [value, focused]);
  return (
    <input
      aria-label={label}
      type="number"
      min="0"
      max="10000000"
      step="0.01"
      value={text}
      onFocus={() => setFocused(true)}
      onChange={(e) => {
        setText(e.target.value);
        onChange(e.target.value === "" ? null : Number(e.target.value));
      }}
      onBlur={() => {
        setFocused(false);
        const n = text === "" ? null : Math.round(Number(text) * 100) / 100;
        setText(n === null ? "" : n.toFixed(2));
        if (n !== value) onChange(n);
      }}
    />
  );
}
