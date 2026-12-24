# Datos inventados para el Redmine de prueba. Se puede ejecutar más de una vez.
require 'redmine/default_data/loader'
I18n.locale = :es
ActiveJob::Base.logger = Logger.new(nil)
Redmine::DefaultData::Loader.load('es') if Redmine::DefaultData::Loader.no_data?

Setting.default_language = 'es'
Setting.text_formatting = 'textile'
Setting.rest_api_enabled = '1'
Setting.login_required = '1'

user = User.find_by(login: 'demo') || User.new(firstname: 'Persona', lastname: 'De Prueba', mail: 'demo@example.com', language: 'es')
if user.new_record?
  user.login = 'demo'
  user.password = user.password_confirmation = 'demo1234'
  user.must_change_passwd = false
  user.save!
end

def project(identifier, name, user)
  Project.find_by(identifier: identifier) || Project.create!(name: name, identifier: identifier, is_public: false).tap do |made|
    made.trackers = Tracker.all
    made.enabled_module_names = %w[issue_tracking]
    Member.create!(project: made, principal: user, roles: [Role.givable.order(:position).first])
  end
end

app = project('app-demo', 'App de demostración', user)
web = project('web-demo', 'Web de demostración', user)

if app.issues.empty?
  tracker = ->(at) { Tracker.sorted.to_a[at] }
  status = ->(name) { IssueStatus.find_by!(name: name) }
  priority = ->(name) { IssuePriority.find_by!(name: name) }
  add = lambda do |project, subject, state, level, kind: 1, parent: nil, mine: false, text: ''|
    issue = Issue.new(project: project, tracker: tracker.(kind), author: user, subject: subject, description: text,
                      status: status.(state), priority: priority.(level), assigned_to: (user if mine))
    issue.parent_issue_id = parent.id if parent
    issue.notify = false
    issue.save!
    issue
  end
  login = add.(app, 'Acceso a la aplicación', 'En curso', 'Alta', text: "h2. Objetivo\n\nQue se pueda entrar con *correo* y contraseña.\n\n* Pantalla de inicio\n* Recordar el usuario")
  add.(app, 'Pantalla de inicio de sesión', 'En curso', 'Alta', parent: login, mine: true, text: "Dos campos y un botón @Entrar@.\n\n<pre><code class=\"kotlin\">\nfun entrar(correo: String, clave: String)\n</code></pre>")
  add.(app, 'Recordar el usuario', 'Nueva', 'Normal', parent: login, mine: true)
  add.(app, 'La aplicación se cierra al girar la pantalla', 'Nueva', 'Urgente', kind: 0, mine: true, text: "# Abrir el detalle\n# Girar el teléfono\n# Se cierra")
  add.(app, 'Icono nuevo', 'Cerrada', 'Baja')
  add.(app, 'Modo oscuro', 'Resuelta', 'Normal')
  add.(web, 'Página de contacto', 'Nueva', 'Normal', mine: true)
end

puts '', 'Listo: http://localhost:8085', '  Usuario: demo   Contraseña: demo1234', "  Clave de API: #{user.api_key}", ''
