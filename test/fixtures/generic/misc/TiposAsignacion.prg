define class TiposAsignacion as Custom
	oProp = .NULL.
	function Contar() as Integer
		return 1
	endfunc
	function Nombre() as Character
		return "x"
	endfunc
	function Hacer() as Void
		local lcTexto as Character, lnTotal as Numeric, ldFecha as Date, loObj as Custom, luLibre
		local loOtro
		lcTexto = 5
		lnTotal = "cinco"
		lnTotal = this.Nombre()
		lcTexto = lnTotal
		m.lcTexto = .T.
		lcTexto = this.Nombre()
		lnTotal = this.Contar()
		lnTotal = 1.5
		ldFecha = {^2026-01-01 10:30}
		loObj = .NULL.
		luLibre = 1
		lnTotal = lnTotal + 1
		lcTexto = NoExiste()
		lcTexto = loOtro.Contar()
		this.oProp = 5
		loObj = this
	endfunc
enddefine
