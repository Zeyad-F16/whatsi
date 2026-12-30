module.exports = {
  apps: [
    {
      name: 'whatsi-dashboard',
      script: 'server.js',
      instances: 1,
      autorestart: true,
      watch: false,
      env: {
        NODE_ENV: 'production',
        PORT: 3050,
        // الموقع يسمع على الجهاز بس؛ الدخول من برة عن طريق Nginx بـ HTTPS
        HOST: '127.0.0.1'
      }
    }
  ]
};
