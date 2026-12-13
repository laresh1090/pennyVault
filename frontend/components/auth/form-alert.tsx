/** Error / success message at the top of an auth form. */
export default function FormAlert({ message, ok = false }: { message: string | null; ok?: boolean }) {
  if (!message) return null;
  return (
    <div className={`pv-form-alert${ok ? " ok" : ""}`} role={ok ? "status" : "alert"}>
      <i className={`fa-regular ${ok ? "fa-circle-check" : "fa-circle-exclamation"}`}></i>
      <span>{message}</span>
    </div>
  );
}
