import { useEffect, useState } from "react";
import type { ChildInfo } from "../shared/types.ts";
import { ChildHomePage, Picker } from "./Home.tsx";
import { Lesson } from "./Lesson.tsx";
import { Parent } from "./Parent.tsx";

type Page =
  | { at: "picker" }
  | { at: "child"; childId: number }
  | { at: "lesson"; child: ChildInfo; lessonId: number; mode: "full" | "recheck" };

export function App() {
  // The parent page has its own address (#/parent) so it can be bookmarked; the rest is one flow.
  const [parent, setParent] = useState(location.hash === "#/parent");
  const [page, setPage] = useState<Page>({ at: "picker" });

  useEffect(() => {
    const onHash = () => setParent(location.hash === "#/parent");
    addEventListener("hashchange", onHash);
    return () => removeEventListener("hashchange", onHash);
  }, []);

  if (parent) return <Parent />;
  if (page.at === "lesson") {
    return (
      <Lesson
        child={page.child}
        lessonId={page.lessonId}
        mode={page.mode}
        onExit={() => setPage({ at: "child", childId: page.child.id })}
      />
    );
  }
  if (page.at === "child") {
    return (
      <ChildHomePage
        childId={page.childId}
        onBack={() => setPage({ at: "picker" })}
        onStart={(child, lessonId, mode) => setPage({ at: "lesson", child, lessonId, mode })}
      />
    );
  }
  return <Picker onPick={(childId) => setPage({ at: "child", childId })} />;
}
