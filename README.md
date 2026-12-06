# MentorLagbe – Backend Server

MentorLagbe is a Smart Tuition & Mentorship Platform. This repository contains
the backend REST API built with Node.js, Express.js, TypeScript, and MongoDB.

The backend manages authentication authorization, users, tuition listings,
student applications, admin operations, and payment records.

## Features

- RESTful API using Express.js.
- MongoDB database integration.
- Better Auth JWT verification using JOSE.
- Role-based authorization for Students, Tutors, and Admins.
- Custom authentication middleware.
- Create and manage tuition listings.
- Browse approved and active tuition posts.
- Search and filter tuition listings.
- Student tuition applications.
- Tutor applicant management.
- User profile management.
- Admin user and tuition management.
- Dashboard statistics for all roles.
- Payment transaction records.
- Input validation and error handling.

## Technologies Used

- Node.js
- Express.js
- TypeScript
- MongoDB
- Better Auth
- JOSE
- CORS
- dotenv
- Stripe

## Database Collections

The application uses four MongoDB collections:

1. `users`
2. `tuitions`
3. `applications`
4. `payments`

## Installation and Setup

1. Clone the server repository:

   ```bash
   git clone https://github.com/shakibhasanonly/MentorLagbe-server.git
   ```

2. Go to the server directory:

   ```bash
   cd MentorLagbe-server
   ```

3. Install dependencies:

   ```bash
   npm install
   ```

4. Create a `.env` file in the server root directory and configure the required
   environment variables.

5. Start the development server:

   ```bash
   npm run dev
   ```

6. The server will run at:

   http://localhost:5000

## Available Scripts

| Command         | Description              |
| --------------- | ------------------------ |
| `npm run dev`   | Start development server |
| `npm run build` | Compile TypeScript       |
| `npm start`     | Start production server  |

## Environment Variables

Configure these variables in your `.env` file:

- `PORT`
- `MONGODB_URI`
- `BETTER_AUTH_URL`

Add other required secrets according to your project configuration.

Never commit `.env` files or secret credentials to GitHub.

## API Overview

| Method | Endpoint                   | Purpose                      |
| ------ | -------------------------- | ---------------------------- |
| GET    | `/`                        | Server health check          |
| GET    | `/tuitions`                | Browse tuition listings      |
| GET    | `/tuitions/:id`            | Get tuition details          |
| POST   | `/tuitions`                | Create a tuition post        |
| GET    | `/tutor/my-tuitions`       | Get tutor's tuition posts    |
| GET    | `/tutor/dashboard/stats`   | Tutor dashboard statistics   |
| POST   | `/applications`            | Apply for a tuition          |
| GET    | `/student/dashboard/stats` | Student dashboard statistics |
| GET    | `/student/applications`    | Get student applications     |
| GET    | `/tutor/applicants`        | Get tutor applicants         |
| GET    | `/admin/dashboard/stats`   | Admin dashboard statistics   |
| GET    | `/admin/users`             | Manage users                 |
| GET    | `/admin/tuitions`          | Manage tuition posts         |
| GET    | `/admin/transactions`      | View transactions            |
| GET    | `/users/me`                | Get current user profile     |
| PATCH  | `/users/me`                | Update current user profile  |

Protected endpoints require a valid JWT bearer token and the appropriate user
role.

## Project Links

- **Live Site:** To be added after deployment.
- **Client Repository:** https://github.com/shakibhasanonly/MentorLagbe
- **Server Repository:** https://github.com/shakibhasanonly/MentorLagbe-server

## License
