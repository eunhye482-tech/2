begin;

create table public.classroom_members (
  user_id uuid primary key references auth.users(id) on delete cascade,
  class_code text not null check (length(class_code) between 1 and 64),
  display_name text not null check (length(display_name) between 1 and 80),
  role text not null check (role in ('student', 'teacher'))
);

create index classroom_members_class on public.classroom_members (class_code, role);

create table public.classroom_learning (
  user_id uuid primary key references public.classroom_members(user_id) on delete cascade,
  revision integer not null default 0,
  state jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

alter table public.classroom_members enable row level security;
alter table public.classroom_learning enable row level security;

revoke all on public.classroom_members, public.classroom_learning from anon, authenticated;
grant select on public.classroom_members, public.classroom_learning to authenticated;

create policy read_own_membership on public.classroom_members
  for select to authenticated using (user_id = (select auth.uid()));

create policy read_own_learning on public.classroom_learning
  for select to authenticated using (user_id = (select auth.uid()));

create function public.save_classroom_learning(expected_revision integer, new_state jsonb)
returns boolean language plpgsql security definer set search_path = ''
as $$
declare
  student_id uuid := auth.uid();
begin
  if not exists (
    select 1 from public.classroom_members
    where user_id = student_id and role = 'student'
  ) then
    raise exception 'Student membership required' using errcode = '42501';
  end if;

  if new_state is null or jsonb_typeof(new_state) <> 'object'
     or jsonb_typeof(new_state -> 'books') is distinct from 'array'
     or jsonb_typeof(new_state -> 'progress') is distinct from 'object'
     or octet_length(new_state::text) > 1048576 then
    raise exception 'Invalid learning record' using errcode = '22023';
  end if;

  insert into public.classroom_learning (user_id)
    values (student_id) on conflict (user_id) do nothing;

  update public.classroom_learning
    set state = new_state, revision = revision + 1, updated_at = now()
    where user_id = student_id and revision = expected_revision;
  return found;
end;
$$;

create function public.classroom_report()
returns table(display_name text, progress jsonb, updated_at timestamptz)
language sql stable security definer set search_path = ''
as $$
  select student.display_name, coalesce(learning.state -> 'progress', '{}'::jsonb), learning.updated_at
  from public.classroom_members teacher
  join public.classroom_members student
    on student.class_code = teacher.class_code and student.role = 'student'
  left join public.classroom_learning learning on learning.user_id = student.user_id
  where teacher.user_id = auth.uid() and teacher.role = 'teacher'
  order by student.display_name, student.user_id;
$$;

revoke all on function public.save_classroom_learning(integer,jsonb), public.classroom_report() from public, anon;
grant execute on function public.save_classroom_learning(integer,jsonb), public.classroom_report() to authenticated;

commit;
