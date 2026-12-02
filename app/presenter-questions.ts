interface Question {
  id: string;
  question: string;
  answered: boolean;
  reply?: string;
  liveOnly?: boolean;
}

export function presenterQuestions(course: string) {
  const panel = document.querySelector<HTMLElement>("#questions")!;
  const list = document.querySelector<HTMLElement>("#queue")!;
  const prompt = document.querySelector<HTMLElement>("#questionPrompt")!;
  const count = document.querySelector<HTMLElement>("#questionCount")!;
  const endpoint = "/api/questions/" + encodeURIComponent(course);
  panel.hidden = false;
  const notify = document.querySelector<HTMLButtonElement>("#notify")!;
  if ("Notification" in window && Notification.permission === "default") {
    notify.hidden = false;
    notify.onclick = async () => {
      const permission = await Notification.requestPermission();
      notify.hidden = permission !== "default";
      prompt.textContent =
        permission === "granted"
          ? "Desktop alerts enabled."
          : "Question alerts will appear here.";
    };
  }
  const rows = new Map<string, HTMLElement>();
  let loaded = false,
    busy = false;
  function row(q: Question) {
    const article = document.createElement("article");
    const question = document.createElement("p");
    question.textContent = q.question;
    article.append(question);
    const actions = document.createElement("form");
    const field = document.createElement("textarea");
    field.setAttribute("aria-label", "Reply to " + q.question);
    field.placeholder = "Write a reply";
    field.maxLength = 1200;
    field.required = true;
    const send = document.createElement("button");
    send.textContent = "Send reply";
    const live = document.createElement("button");
    live.type = "button";
    live.textContent = "Mark answered live";
    const note = document.createElement("span");
    note.setAttribute("role", "status");
    async function answer(written: boolean) {
      send.disabled = live.disabled = true;
      try {
        const response = await fetch(endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            id: q.id,
            ...(written && { reply: field.value.trim() }),
          }),
        });
        if (!response.ok) throw Error((await response.json()).error);
        await refresh();
      } catch (error) {
        note.textContent =
          error instanceof Error ? error.message : "Could not save answer.";
      } finally {
        send.disabled = live.disabled = false;
      }
    }
    actions.onsubmit = (event) => {
      event.preventDefault();
      void answer(true);
    };
    live.onclick = () => void answer(false);
    if (!q.liveOnly) actions.append(field, send);
    actions.append(live, note);
    article.append(actions);
    return article;
  }
  async function refresh() {
    if (busy) return;
    busy = true;
    try {
      const response = await fetch(endpoint);
      if (!response.ok) throw Error();
      const items: Question[] = await response.json();
      let arrivals = 0;
      for (const q of items) {
        let article = rows.get(q.id);
        if (!article) {
          article = row(q);
          list.prepend(article);
          rows.set(q.id, article);
          if (!q.answered) arrivals++;
        }
        if (q.answered && article.querySelector("form")) {
          const answer = document.createElement("small");
          answer.textContent = q.reply
            ? "Replied: " + q.reply
            : "Answered live";
          article.querySelector("form")!.replaceWith(answer);
          list.append(article);
        }
      }
      const open = items.filter((item) => !item.answered).length;
      count.textContent = open + " open";
      document.title = (open ? "(" + open + ") " : "") + "CNE live classroom";
      if (arrivals && loaded) {
        prompt.textContent =
          arrivals === 1
            ? "New participant question"
            : arrivals + " new participant questions";
        panel.querySelector("details")!.open = true;
        if (
          document.hidden &&
          "Notification" in window &&
          Notification.permission === "granted"
        ) {
          try {
            const alert = new Notification(prompt.textContent, {
              tag: "classroom-" + course,
            });
            alert.onclick = () => {
              window.focus();
              alert.close();
            };
          } catch {
            /* In-classroom alerts remain available. */
          }
        }
      } else if (!loaded || !open || prompt.dataset.failed)
        prompt.textContent = "";
      delete prompt.dataset.failed;
      loaded = true;
    } catch {
      prompt.textContent = "Question queue unavailable. Retrying…";
      prompt.dataset.failed = "1";
    } finally {
      busy = false;
    }
  }
  void refresh();
  window.setInterval(refresh, 5000);
}
