import type { Agreement } from "@/lib/api";

/** The agreement as buyers see it. Also used by the checkout page. */
export default function AgreementView({ agreement, sample }: { agreement: Agreement; sample?: boolean }) {
  return (
    <div className="pv-agreement">
      {sample && (
        <div className="d-note warn mb-3">
          <i className="fa-regular fa-circle-info"></i>
          <span>Example numbers for a sample item. Buyers see their own item, plan and dates.</span>
        </div>
      )}
      <h5>{agreement.title}</h5>
      {agreement.sections.map((s) => (
        <section key={s.heading}>
          <h6>{s.heading}</h6>
          {s.paragraphs.map((p, i) => (
            <p key={i}>{p}</p>
          ))}
          {s.table && (
            <table className="pv-agreement-table">
              <tbody>
                {s.table.map(([a, b]) => (
                  <tr key={a}>
                    <td>{a}</td>
                    <td className="num">{b}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      ))}
      <p className="pv-agreement-consent">
        <i className="fa-regular fa-square-check"></i> {agreement.consent}
      </p>
      <p className="pv-agreement-version">Agreement version {agreement.version}</p>
    </div>
  );
}
