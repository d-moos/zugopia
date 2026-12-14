import React, { useMemo } from "react";
import { resolveText } from "../../rpg/core/i18n";
import { useRpgStore } from "../../rpg/core/store";
import { MAP } from "../../maps";

const CheckBox: React.FC<{ done: boolean }> = ({ done }) => (
  <span className={`hud-quests-box${done ? " hud-quests-is-done" : ""}`} aria-hidden="true">
    {done && (
      <svg viewBox="0 0 12 12" width="11" height="11">
        <path d="M2.2 6.3l2.4 2.4 5.2-5.4" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    )}
  </span>
);

/** Quests (active, then completed) on the left, bag (wallet + items) on the right. */
export const QuestsPage: React.FC = () => {
  const bundle = useRpgStore((s) => s.bundle);
  const locale = useRpgStore((s) => s.locale);
  const activeQuests = useRpgStore((s) => s.activeQuests);
  const completedQuests = useRpgStore((s) => s.completedQuests);
  const chf = useRpgStore((s) => s.chf);
  const inventory = useRpgStore((s) => s.inventory);

  const quests = useMemo(() => {
    if (!bundle) return { active: [], completed: [], hidden: 0 };
    const t = (key: string | undefined) => resolveText(bundle, locale, key);

    const active = Object.entries(activeQuests).flatMap(([questId, state]) => {
      const quest = bundle.quests.find((q) => q.id === questId);
      if (!quest) return [];
      const stage = quest.stages.find((st) => st.id === state.stageId);
      return [
        {
          id: quest.id,
          title: t(quest.titleKey),
          summary: t(quest.summaryKey),
          stageTitle: stage ? t(stage.titleKey) : "",
          stageDesc: stage ? t(stage.descriptionKey) : "",
          objectives: (stage?.objectives ?? []).map((o) => ({
            id: o.id,
            text: t(o.textKey),
            done: state.completedObjectives.includes(o.id),
          })),
        },
      ];
    });

    const completed = completedQuests.flatMap((questId) => {
      const quest = bundle.quests.find((q) => q.id === questId);
      return quest ? [{ id: quest.id, title: t(quest.titleKey), summary: t(quest.summaryKey) }] : [];
    });

    const hidden = bundle.quests.filter(
      (q) => !activeQuests[q.id] && !completedQuests.includes(q.id)
    ).length;

    return { active, completed, hidden };
  }, [bundle, locale, activeQuests, completedQuests]);

  const items = useMemo(() => {
    if (!bundle) return [];
    return Object.entries(inventory)
      .filter(([, qty]) => qty > 0)
      .flatMap(([itemId, qty]) => {
        const def = bundle.items.find((i) => i.id === itemId);
        if (!def) return [];
        return [
          {
            id: def.id,
            icon: def.icon,
            name: resolveText(bundle, locale, def.nameKey),
            desc: resolveText(bundle, locale, def.descKey),
            qty,
          },
        ];
      });
  }, [bundle, locale, inventory]);

  const nothingYet = quests.active.length === 0 && quests.completed.length === 0;

  return (
    <div className="hud-book-page">
      <div className="hud-book-col">
        <h2 className="hud-book-h2">Quests</h2>

        {nothingYet && (
          <div className="hud-card hud-quests-empty">
            <p className="hud-book-text">No quests yet. Talk to people around town.</p>
          </div>
        )}

        {quests.active.map((q) => (
          <article key={q.id} className="hud-card hud-quests-card hud-quests-is-active">
            <div className="hud-label">Active</div>
            <h3 className="hud-quests-title">{q.title}</h3>
            {q.summary && <p className="hud-book-text">{q.summary}</p>}
            {(q.stageTitle || q.stageDesc) && (
              <div className="hud-quests-stage">
                {q.stageTitle && <div className="hud-quests-stagetitle">{q.stageTitle}</div>}
                {q.stageDesc && <p className="hud-book-text">{q.stageDesc}</p>}
              </div>
            )}
            {q.objectives.length > 0 && (
              <ul className="hud-quests-objectives">
                {q.objectives.map((o) => (
                  <li key={o.id} className={o.done ? "hud-quests-is-done" : undefined}>
                    <CheckBox done={o.done} />
                    <span>
                      {o.text}
                      <span className="hud-book-sr">{o.done ? " (done)" : " (to do)"}</span>
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </article>
        ))}

        {quests.completed.map((q) => (
          <article key={q.id} className="hud-card hud-quests-card hud-quests-is-completed">
            <div className="hud-label hud-quests-donelabel">Completed</div>
            <h3 className="hud-quests-title">{q.title}</h3>
            {q.summary && <p className="hud-book-text">{q.summary}</p>}
          </article>
        ))}

        {quests.hidden > 0 && (
          <p className="hud-quests-more">
            {quests.hidden === 1
              ? `1 more story is waiting somewhere in ${MAP.label}.`
              : `${quests.hidden} more stories are waiting somewhere in ${MAP.label}.`}
          </p>
        )}
      </div>

      <div className="hud-book-col">
        <h2 className="hud-book-h2">Bag</h2>

        <div className="hud-card hud-quests-wallet">
          <svg viewBox="0 0 32 32" width="34" height="34" aria-hidden="true" className="hud-quests-coin">
            <circle cx="16" cy="16" r="13" fill="var(--hud-gold)" stroke="var(--hud-ink)" strokeWidth="3" />
            <circle cx="16" cy="16" r="7.5" fill="none" stroke="var(--hud-ink)" strokeWidth="2" opacity="0.45" />
          </svg>
          <div>
            <div className="hud-label">Wallet</div>
            <div className="hud-quests-chf">
              {chf} <small>CHF</small>
            </div>
          </div>
        </div>

        {items.length === 0 ? (
          <div className="hud-card hud-quests-empty">
            <p className="hud-book-text">Your bag is empty. Things you find or are given will show up here.</p>
          </div>
        ) : (
          <ul className="hud-quests-items">
            {items.map((it) => (
              <li key={it.id} className="hud-card hud-quests-item">
                <span className="hud-quests-icon" aria-hidden="true">
                  {it.icon}
                </span>
                <div className="hud-quests-itembody">
                  <div className="hud-quests-itemname">
                    <span>{it.name}</span>
                    <span className="hud-quests-qty" aria-label={`Quantity ${it.qty}`}>
                      ×{it.qty}
                    </span>
                  </div>
                  {it.desc && <p className="hud-book-text">{it.desc}</p>}
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
};
