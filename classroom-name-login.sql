begin;

alter table public.classroom_members
  add column login_alias text unique check (login_alias ~ '^[가-힣]{2,20}$');

create function public.classroom_student_login(student_alias text)
returns text
language sql stable security definer set search_path = ''
as $$
  select users.email::text
  from public.classroom_members member
  join auth.users users on users.id = member.user_id
  where member.role = 'student'
    and member.login_alias = student_alias
    and users.email ~ '^[a-z0-9][a-z0-9._-]*@classroom[.]example[.]invalid$';
$$;

revoke all on function public.classroom_student_login(text) from public;
grant execute on function public.classroom_student_login(text) to anon, authenticated;

commit;
