# 수업 모드 연결

1. 학원 소유의 Supabase 프로젝트를 만듭니다.
2. SQL Editor에서 `classroom.sql`을 한 번 실행합니다.
3. Authentication 설정에서 신규 사용자 공개 가입을 끕니다. Authentication의 Users에서 선생님과 학생 계정을 만들고 이메일을 확인된 상태로 설정합니다. 학생 계정의 로그인 주소는 예를 들어 `student01@classroom.example.invalid`로 만들 수 있습니다. 학생은 화면에 `student01`과 배정받은 비밀번호만 입력합니다. 선생님은 등록된 전체 이메일 주소로 로그인할 수도 있습니다.
4. 아래 SQL의 예시 UUID를 Authentication Users에 표시된 해당 계정 UUID로 바꾼 뒤 실행합니다. 같은 반의 학생과 선생님은 같은 `class_code`를 사용합니다. 화면에 보여도 되는 이름이나 별명을 등록합니다.

```sql
insert into public.classroom_members (user_id, class_code, display_name, role)
values
  ('TEACHER_USER_UUID', 'reading-a', '선생님', 'teacher'),
  ('STUDENT_USER_UUID', 'reading-a', '학생 01', 'student');
```

5. `classroom-config.js`에 프로젝트 URL과 공개용 Publishable key를 넣고 GitHub Pages에 함께 배포합니다. 비밀 키나 데이터베이스 비밀번호를 앱 파일에 넣지 않습니다. `loginDomain`은 학생 계정을 만들 때 사용한 도메인과 일치해야 합니다.
6. 학생 계정 두 개와 선생님 계정 하나로 접속을 확인합니다. 학생은 자신의 단어장과 학습 기록을 동기화할 수 있고, 선생님은 같은 반의 학습 현황을 볼 수 있습니다. 학생이 이전 브라우저에서 만든 기록을 옮기려면 해당 기기에서 로그인한 뒤 **이 기기 기록 가져오기**를 누릅니다.

프로젝트 URL과 공개 키가 비어 있으면 현재의 기기별 체험 모드로 열립니다.
