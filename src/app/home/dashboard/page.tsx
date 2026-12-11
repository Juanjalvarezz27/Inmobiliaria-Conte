import { redirect } from "next/navigation";

// El proxy de NextAuth redirige al portal específico según rol cuando hay sesión activa
export default function DashboardRedirectPage() {
  redirect("/home/login");
}
