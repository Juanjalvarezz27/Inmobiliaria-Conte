import { redirect } from "next/navigation";

// El proxy de NextAuth redirige al dashboard según rol cuando hay sesión activa
export default function HomePage() {
  redirect("/home/login");
}