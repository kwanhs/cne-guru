interface Account {
  id: string;
  email: string;
  verified: boolean;
}
export const workspacePage =
  (location.pathname === "/login" &&
    new URLSearchParams(location.search).get("account") !== "learner") ||
  [
    "/workspace",
    "/workspace/login",
    "/workspace/accounts",
    "/workspace/settings",
  ].includes(location.pathname);
const main = () => document.querySelector<HTMLElement>("#main")!;
async function api(path: string, body?: Record<string, string>) {
  const unavailable = workspacePage
    ? "Workspace sign-in is temporarily unavailable. Please try again."
    : "Account service is temporarily unavailable. Please try again.";
  const res = await fetch(
    (workspacePage ? "/api/workspace-auth/" : "/api/auth/") + path,
    {
      cache: "no-store",
      headers: {
        Accept: "application/json",
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      ...(body
        ? {
            method: "POST",
            body: JSON.stringify(body),
          }
        : {}),
    },
  );
  if (path === "login" && res.status === 401)
    throw Error("Email or password is incorrect.");
  const value = await res.json().catch(() => {
    throw Error(unavailable);
  });
  if (!res.ok) throw Error(value?.error || unavailable);
  return value;
}
export async function requireAccount(): Promise<void> {
  if (location.protocol === "file:") return;
  const me: Account | null = await api("me");
  if (me) {
    if (workspacePage)
      document.querySelector("aside")!.removeAttribute("hidden");
    const bar = document.querySelector(".headerinfo")!;
    if (!document.querySelector("#logout")) {
      const label = document.createElement("span");
      label.textContent = me.email;
      label.className = "small";
      const logout = document.createElement("button");
      logout.id = "logout";
      logout.textContent = "Sign out";
      logout.onclick = async () => {
        logout.disabled = true;
        try {
          await api("logout", {});
          location.replace(workspacePage ? "/login" : "/login?account=learner");
        } catch {
          logout.disabled = false;
          logout.textContent = "Retry sign out";
        }
      };
      bar.append(label, logout);
    }
    if (workspacePage) {
      const access = await api("access");
      if (access.role === "superadmin") {
        document.querySelector("aside")!.hidden = true;
        if (location.pathname !== "/workspace/accounts") {
          location.replace("/workspace/accounts");
          await new Promise<void>(() => {});
        }
      }
      if (
        location.pathname === "/login" ||
        location.pathname === "/workspace/login"
      )
        history.replaceState({}, "", "/workspace");
      return;
    }
    if (!(await api("profile")).complete) {
      main().innerHTML =
        '<section class="formcard"><h1>Professional profile</h1><form id="professional"><label>Full name as it should appear on certificates<input name="name" maxlength="160" autocomplete="name" required></label><label>NCHK registration or enrolment numbers, one per line<textarea name="numbers" required></textarea></label><p role="alert"></p><button class="primary">Save profile</button></form></section>';
      await new Promise<void>((resolve) => {
        const form = document.querySelector<HTMLFormElement>("#professional")!;
        form.onsubmit = async (e) => {
          e.preventDefault();
          const fields = new FormData(form);
          const button = form.querySelector("button")!;
          button.disabled = true;
          try {
            await api("profile", {
              name: String(fields.get("name")),
              numbers: String(fields.get("numbers")),
            });
            resolve();
          } catch (error) {
            form.querySelector("p")!.textContent =
              error instanceof Error
                ? error.message
                : "Unable to save profile.";
            button.disabled = false;
          }
        };
      });
    }
    if (location.pathname === "/login") history.replaceState({}, "", "/");
    return;
  }
  document.querySelector("aside")!.setAttribute("hidden", "");
  document.body.classList.add("learner");
  await new Promise<void>((resolve) => {
    const invite = workspacePage
      ? new URLSearchParams(location.hash.slice(1)).get("invite")
      : null;
    if (workspacePage && !invite && location.pathname === "/workspace")
      history.replaceState(
        {},
        "",
        "/workspace/login" + location.search + location.hash,
      );
    let register = !!invite;
    const show = () => {
      main().innerHTML = `<section class="formcard"><h1>${workspacePage ? (invite ? "Activate workspace account" : "Workspace sign in") : register ? "Create learner account" : "Learner sign in"}</h1><p>${register ? "Use your course registration email." : workspacePage ? "Enter your workspace credentials." : "Sign in to take part in your course."}</p><form id="accountForm"><label>Email address<input type="email" name="email" autocomplete="username" maxlength="254" required></label><label>Password<input type="password" name="password" autocomplete="${register ? "new-password" : "current-password"}" ${register ? 'minlength="12"' : ""} maxlength="256" required></label>${register ? '<p class="small muted">Use at least 12 characters. Use your registered course email address.</p><label>Confirm password<input type="password" name="confirm" autocomplete="new-password" minlength="12" maxlength="256" required></label>' : ""}<p id="authError" role="alert"></p><button class="primary">${register ? "Create account" : "Sign in"}</button></form><p><button id="switchAccount" class="linklike">${register ? "Already registered? Sign in" : "Create an account"}</button></p></section>`;
      const change =
        document.querySelector<HTMLButtonElement>("#switchAccount")!;
      change.hidden = workspacePage;
      change.onclick = () => {
        register = !register;
        show();
      };
      document.querySelector<HTMLFormElement>("#accountForm")!.onsubmit =
        async (event) => {
          event.preventDefault();
          const form = event.currentTarget as HTMLFormElement;
          const fields = new FormData(form);
          const email = String(fields.get("email")),
            password = String(fields.get("password"));
          const error = document.querySelector<HTMLElement>("#authError")!;
          if (register && password !== fields.get("confirm")) {
            error.textContent = "Passwords must match.";
            return;
          }
          const button = form.querySelector("button")!;
          button.disabled = true;
          document.querySelector<HTMLButtonElement>(
            "#switchAccount",
          )!.disabled = true;
          try {
            await api(invite ? "activate" : register ? "register" : "login", {
              email,
              password,
              ...(invite ? { invite } : {}),
            });
            document.body.classList.remove("learner");
            await requireAccount();
            resolve();
          } catch (e) {
            error.textContent =
              e instanceof Error ? e.message : "Account service unavailable.";
            button.disabled = false;
            document.querySelector<HTMLButtonElement>(
              "#switchAccount",
            )!.disabled = false;
          }
        };
    };
    show();
  });
}

export async function workspaceAccounts() {
  const access = await api("access");
  const box = main();
  if (access.role !== "superadmin") {
    box.textContent = "Superadmin access required.";
    return;
  }
  box.innerHTML =
    '<section class="org-admin"><h1>Organisation administration</h1><div class="admin-panels"><form class="formcard" id="createOrg"><h2>Create organisation</h2><label>New organisation name<input name="name" maxlength="160" required></label><button>Create organisation</button><p role="status"></p></form><form class="formcard" id="inviteAdmin"><h2>Invite workspace administrator</h2><label>Organisation<select required name="organisation"></select></label><label>Staff email address<input type="email" name="email" required maxlength="254"></label><button>Create activation link</button><p role="status"></p><label hidden>Personal activation link<input readonly></label></form></div></section>';
  const form = box.querySelector<HTMLFormElement>("#inviteAdmin")!;
  const organisations = form.querySelector("select")!;
  async function refresh() {
    const rows = (await api("organisations")) as { id: string; name: string }[];
    organisations.replaceChildren(...rows.map((o) => new Option(o.name, o.id)));
  }
  await refresh();
  const create = box.querySelector<HTMLFormElement>("#createOrg")!;
  create.onsubmit = async (e) => {
    e.preventDefault();
    const submit = create.querySelector("button")!;
    submit.disabled = true;
    try {
      const org = await api("organisations", {
        name: String(new FormData(create).get("name")),
      });
      await refresh();
      organisations.value = org.id;
      create.reset();
      create.querySelector("p")!.textContent = "Organisation created.";
    } catch (error) {
      create.querySelector("p")!.textContent =
        error instanceof Error
          ? error.message
          : "Unable to create organisation.";
    } finally {
      submit.disabled = false;
    }
  };

  form.onsubmit = async (event) => {
    event.preventDefault();
    const button = form.querySelector("button")!,
      status = form.querySelector("p")!,
      output = form.querySelector<HTMLInputElement>("input[readonly]")!;
    output.parentElement!.hidden = true;
    output.value = "";
    button.disabled = true;
    try {
      const data = await api("invitations", {
        email: String(new FormData(form).get("email")),
        organisation: organisations.value,
      });
      output.value = new URL(data.path, location.origin).href;
      output.parentElement!.hidden = false;
      output.select();
      status.textContent =
        "Send this link privately to the staff member. It expires in 24 hours.";
    } catch (e) {
      status.textContent =
        e instanceof Error ? e.message : "Unable to create account.";
    } finally {
      button.disabled = false;
    }
  };
}
